import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import { bodyZoom } from '../../lib/body-zoom'
import {
  Archive,
  ClipboardCopy,
  ExternalLink,
  MoveRight,
  Pin,
  PinOff,
  RotateCcw,
  ScrollText,
  Trash2,
  X
} from 'lucide-react'
import {
  KubaiBot as Bot,
  KubaiEye as Eye,
  KubaiFolder as Folder,
  KubaiFolderPlus as FolderPlus,
  KubaiPlus as Plus,
  KubaiSquarePen as PencilLine
} from '../icons/kubai-main-icons'
import type { NormalizedThread } from '../../agent/types'
import { workspaceLabelFromPath } from '../../lib/workspace-label'
import { normalizeWorkspaceRoot } from '../../lib/workspace-path'
import { openCodeProjectManage } from '../../store/code-workspace-project-editor'
import { threadLooksRunning } from '../../store/chat-store-runtime-helpers'
import { openSessionWatch, watchAvailable } from '../rooms/session-watch'
import { sendThreadToBot, watchThreadWithBot } from '../rooms/workbench-bridge-actions'
import { addThreadToDailyNotes } from '../rooms/daily-notes-workbench-sync'
import type { SidebarThreadWorktreeRecord } from './sidebar-project-selectors'
import type { SidebarVirtualFolder } from './sidebar-folders'

type Translate = (key: string, options?: Record<string, unknown>) => string

export type ThreadContextMenuState = {
  thread: NormalizedThread
  worktreeRecord?: SidebarThreadWorktreeRecord
  x: number
  y: number
}

export type WorkspaceContextMenuState = {
  workspacePath: string
  x: number
  y: number
}

export type FolderContextMenuState = {
  workspacePath: string
  folder: SidebarVirtualFolder
  x: number
  y: number
}

export type MoveThreadDialogState = {
  thread: NormalizedThread
  targets: string[]
  targetWorkspace: string | null
  submitting: boolean
  error?: string
}

export type SidebarActionDialogState = {
  title: string
  description: string
  detail: string
  confirmLabel: string
  danger?: boolean
  submitting: boolean
  onConfirm: () => Promise<void>
}

export type RenameThreadDialogState = {
  thread: NormalizedThread
  value: string
  submitting: boolean
}

export type SidebarFolderDialogState = {
  mode: 'create' | 'rename'
  workspacePath: string
  parentId?: string | null
  folder?: SidebarVirtualFolder
  value: string
  error?: string
}

export function sidebarOverlayPortalHost(
  currentDocument: Document | undefined = typeof document === 'undefined' ? undefined : document
): HTMLElement | null {
  return currentDocument?.body ?? null
}

const SIDEBAR_CONTEXT_MENU_EDGE = 8
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

function safeBodyZoom(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return 1
  }
  return bodyZoom()
}

export function clampSidebarContextMenuPosition(
  point: { x: number; y: number },
  menuSize: { width: number; height: number },
  viewport: { width: number; height: number },
  edge = SIDEBAR_CONTEXT_MENU_EDGE
): { left: number; top: number } {
  const maxLeft = Math.max(edge, viewport.width - menuSize.width - edge)
  const maxTop = Math.max(edge, viewport.height - menuSize.height - edge)
  return {
    left: Math.max(edge, Math.min(point.x, maxLeft)),
    top: Math.max(edge, Math.min(point.y, maxTop))
  }
}

function SidebarContextMenuSurface({
  ariaLabel,
  className,
  x,
  y,
  children
}: {
  ariaLabel: string
  className: string
  x: number
  y: number
  children: ReactNode
}): ReactElement {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [placed, setPlaced] = useState({ left: x, top: y })

  useIsomorphicLayoutEffect(() => {
    setPlaced({ left: x, top: y })
    const menu = menuRef.current
    if (!menu || typeof window === 'undefined') return
    const place = (): void => {
      const zoom = safeBodyZoom()
      const viewport = {
        width: window.innerWidth / zoom,
        height: window.innerHeight / zoom
      }
      const next = clampSidebarContextMenuPosition(
        { x, y },
        { width: menu.offsetWidth, height: menu.offsetHeight },
        viewport
      )
      setPlaced((current) => (current.left === next.left && current.top === next.top ? current : next))
    }
    place()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    observer?.observe(menu)
    return () => observer?.disconnect()
  }, [x, y])

  return (
    <SidebarOverlayPortal>
      <div
        ref={menuRef}
        role="menu"
        aria-label={ariaLabel}
        className={`${className} ds-no-drag fixed z-[1000] max-h-[min(80vh,560px)] overflow-y-auto rounded-[14px] border border-ds-border bg-[var(--surface-3)] p-1.5 text-[13px] text-ds-ink [box-shadow:var(--kun-shadow-lift,0_16px_40px_rgba(16,24,40,0.16))]`}
        style={{ left: placed.left, top: placed.top }}
        onPointerDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.preventDefault()}
      >
        {children}
      </div>
    </SidebarOverlayPortal>
  )
}

function SidebarOverlayPortal({ children }: { children: ReactElement }): ReactElement {
  const host = sidebarOverlayPortalHost()
  return host ? createPortal(children, host) : children
}

export function ThreadRenameDialog({
  state,
  onClose,
  onValueChange,
  onSubmit,
  t
}: {
  state: RenameThreadDialogState
  onClose: () => void
  onValueChange: (value: string) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  t: Translate
}): ReactElement {
  const nextTitle = state.value.trim()
  const canSubmit = Boolean(nextTitle) && nextTitle !== state.thread.title && !state.submitting
  useEscapeToClose(onClose, state.submitting)
  return (
    <SidebarOverlayPortal>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="thread-rename-dialog-title"
        className="ds-no-drag fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/18 px-4 backdrop-blur-[2px] dark:bg-black/35"
        onMouseDown={onClose}
      >
        <form
          onSubmit={onSubmit}
          onMouseDown={(event) => event.stopPropagation()}
          className="w-full max-w-sm rounded-[24px] border border-ds-border bg-ds-card p-5 shadow-[0_24px_72px_rgba(20,47,95,0.22)]"
        >
          <h2 id="thread-rename-dialog-title" className="text-[18px] font-semibold tracking-[-0.035em] text-ds-ink">
            {t('sidebarThreadRename')}
          </h2>
          <p className="mt-2 text-[13px] leading-6 text-ds-muted">{t('sidebarThreadRenamePrompt')}</p>
          <input
            autoFocus
            aria-label={t('sidebarThreadRenamePrompt')}
            disabled={state.submitting}
            value={state.value}
            onChange={(event) => onValueChange(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
            className="mt-4 w-full rounded-xl border border-ds-border bg-ds-main/65 px-3 py-2 text-[14px] text-ds-ink outline-none transition focus:border-accent/40 focus:ring-1 focus:ring-accent/25 disabled:cursor-wait disabled:opacity-70"
          />
          <DialogActions
            submitting={state.submitting}
            confirmDisabled={!canSubmit}
            confirmLabel={t('confirm')}
            onClose={onClose}
            t={t}
          />
        </form>
      </div>
    </SidebarOverlayPortal>
  )
}

export function SidebarFolderDialog({
  state,
  onClose,
  onValueChange,
  onSubmit,
  t
}: {
  state: SidebarFolderDialogState
  onClose: () => void
  onValueChange: (value: string) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  t: Translate
}): ReactElement {
  const nextName = state.value.trim()
  const canSubmit = Boolean(nextName) && (
    state.mode === 'create' || nextName !== state.folder?.name
  )
  useEscapeToClose(onClose, false)
  const title = state.mode === 'create'
    ? t('sidebarFolderCreate')
    : t('sidebarFolderRename')
  const prompt = state.mode === 'create'
    ? t('sidebarFolderCreatePrompt')
    : t('sidebarFolderRenamePrompt')
  return (
    <SidebarOverlayPortal>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sidebar-folder-dialog-title"
        className="ds-no-drag fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/18 px-4 backdrop-blur-[2px] dark:bg-black/35"
        onMouseDown={onClose}
      >
        <form
          onSubmit={onSubmit}
          onMouseDown={(event) => event.stopPropagation()}
          className="w-full max-w-sm rounded-[24px] border border-ds-border bg-ds-card p-5 shadow-[0_24px_72px_rgba(20,47,95,0.22)]"
        >
          <h2 id="sidebar-folder-dialog-title" className="text-[18px] font-semibold tracking-[-0.035em] text-ds-ink">
            {title}
          </h2>
          <p className="mt-2 text-[13px] leading-6 text-ds-muted">{prompt}</p>
          <input
            autoFocus
            aria-label={prompt}
            value={state.value}
            maxLength={80}
            onChange={(event) => onValueChange(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
            className="mt-4 w-full rounded-xl border border-ds-border bg-ds-main/65 px-3 py-2 text-[14px] text-ds-ink outline-none transition focus:border-accent/40 focus:ring-1 focus:ring-accent/25"
          />
          {state.error ? (
            <p className="mt-2 text-[12.5px] leading-5 text-red-600 dark:text-red-300">{state.error}</p>
          ) : null}
          <DialogActions
            submitting={false}
            confirmDisabled={!canSubmit}
            confirmLabel={t('confirm')}
            onClose={onClose}
            t={t}
          />
        </form>
      </div>
    </SidebarOverlayPortal>
  )
}

export function MoveThreadDialog({
  state,
  onClose,
  onPickTarget,
  onConfirm,
  t
}: {
  state: MoveThreadDialogState
  onClose: () => void
  onPickTarget: (workspacePath: string) => void
  onConfirm: () => Promise<void>
  t: Translate
}): ReactElement {
  const threadTitle = state.thread.title.trim() || state.thread.id
  const fromWorkspace = normalizeWorkspaceRoot(state.thread.workspace)
  const selectedTarget = state.targetWorkspace ? normalizeWorkspaceRoot(state.targetWorkspace) : ''
  useEscapeToClose(onClose, state.submitting)
  return (
    <SidebarOverlayPortal>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="move-thread-dialog-title"
        className="ds-no-drag fixed inset-0 z-[85] flex items-center justify-center bg-slate-950/18 px-4 backdrop-blur-[2px] dark:bg-black/35"
        onMouseDown={onClose}
      >
        <div
          onMouseDown={(event) => event.stopPropagation()}
          className="w-full max-w-lg rounded-[24px] border border-ds-border bg-ds-card p-5 shadow-[0_24px_72px_rgba(20,47,95,0.22)]"
        >
          <h2 id="move-thread-dialog-title" className="text-[18px] font-semibold tracking-[-0.035em] text-ds-ink">
            {state.targetWorkspace
              ? t('sidebarThreadMoveDialogTitle', { title: threadTitle })
              : t('sidebarThreadMovePickerTitle')}
          </h2>
          <p className="mt-2 text-[13px] leading-6 text-ds-muted">
            {state.targetWorkspace
              ? t('sidebarThreadMoveDialogDescription', {
                  from: workspaceLabelFromPath(fromWorkspace),
                  to: workspaceLabelFromPath(selectedTarget)
                })
              : t('sidebarThreadMovePickerDescription')}
          </p>
          {state.targetWorkspace ? (
            <div className="mt-4 space-y-2">
              <p className="rounded-2xl border border-ds-border-muted bg-ds-main px-3.5 py-3 text-[13px] leading-6 text-ds-muted">
                {t('sidebarThreadMoveDialogDetail')}
              </p>
              <p className="rounded-2xl border border-amber-300/45 bg-amber-50/75 px-3.5 py-3 text-[12.5px] leading-5 text-amber-900 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-100">
                {t('sidebarThreadMoveMetadataOnlyDetail')}
              </p>
            </div>
          ) : (
            <div className="mt-4 space-y-2">
              {state.targets.length === 0 ? (
                <div className="rounded-2xl border border-ds-border-muted bg-ds-main px-3.5 py-3 text-[13px] leading-6 text-ds-muted">
                  {t('sidebarThreadMoveNoTargets')}
                </div>
              ) : state.targets.map((workspacePath) => (
                <button
                  key={workspacePath}
                  type="button"
                  onClick={() => onPickTarget(workspacePath)}
                  className="flex w-full items-center justify-between gap-3 rounded-2xl border border-ds-border bg-ds-main/55 px-3.5 py-3 text-left transition hover:border-accent/35 hover:bg-accent/6"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium text-ds-ink">
                      {workspaceLabelFromPath(workspacePath)}
                    </span>
                    <span className="mt-1 block truncate text-[12px] text-ds-faint">{workspacePath}</span>
                  </span>
                  <MoveRight className="h-4 w-4 shrink-0 text-ds-faint" strokeWidth={1.9} />
                </button>
              ))}
            </div>
          )}
          {state.error ? <p className="mt-4 text-[12.5px] leading-5 text-red-600 dark:text-red-300">{state.error}</p> : null}
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              disabled={state.submitting}
              onClick={onClose}
              className="rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[13px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-wait disabled:opacity-60"
            >
              {t('cancel')}
            </button>
            {state.targetWorkspace ? (
              <button
                type="button"
                disabled={!selectedTarget || state.submitting}
                onClick={() => void onConfirm()}
                className="rounded-xl bg-accent px-3 py-2 text-[13px] font-semibold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-55"
              >
                {state.submitting ? t('loading') : t('sidebarThreadMoveConfirmButton')}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </SidebarOverlayPortal>
  )
}

export function ThreadContextMenu({
  state,
  busy,
  moveDisabled,
  moveDisabledTitle,
  onClose,
  onMove,
  onPin,
  onRename,
  onSummarize,
  onPrune,
  onCopyId,
  onArchive,
  onDelete,
  onRestore,
  t
}: {
  state: ThreadContextMenuState
  busy: boolean
  moveDisabled: boolean
  moveDisabledTitle?: string
  onClose: () => void
  onMove: () => void
  onPin: () => void
  onRename: () => void
  onSummarize: () => void
  onPrune: () => void
  onCopyId: () => void
  onArchive: () => void
  onDelete: () => void
  onRestore: () => void
  t: Translate
}): ReactElement {
  const archived = state.thread.archived === true
  const pinned = state.thread.pinned === true
  const run = (action: () => void): void => {
    onClose()
    action()
  }
  return (
    <SidebarContextMenuSurface
      ariaLabel={state.thread.title}
      className="ds-thread-context-menu min-w-[210px]"
      x={state.x}
      y={state.y}
    >
      <MenuItem
        icon={pinned ? <PinOff className="h-3.5 w-3.5" strokeWidth={1.9} /> : <Pin className="h-3.5 w-3.5" strokeWidth={1.9} />}
        label={pinned ? t('sidebarThreadUnpin') : t('sidebarThreadPin')}
        disabled={busy || archived}
        onClick={() => run(onPin)}
      />
      <div className="my-1 h-px bg-ds-border-muted" />
      <MenuItem icon={<MoveRight className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('sidebarThreadMove')} disabled={moveDisabled} title={moveDisabledTitle} onClick={() => run(onMove)} />
      <MenuItem icon={<PencilLine className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('sidebarThreadRename')} disabled={busy} onClick={() => run(onRename)} />
      <MenuItem icon={<Bot className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('roomsWorkbenchSendToBot')} disabled={busy} onClick={() => run(() => void sendThreadToBot(state.thread))} />
      {typeof window !== 'undefined' && window.kunGui?.dailyNotes && !window.kunGui?.isRemoteWeb ? (
        <MenuItem icon={<ScrollText className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('dailyNotes.addFromThread')} disabled={busy} onClick={() => run(() => void addThreadToDailyNotes(state.thread))} />
      ) : null}
      {threadLooksRunning(state.thread) && !archived ? <MenuItem icon={<Eye className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('roomsWorkbenchWatchSession')} disabled={busy} onClick={() => run(() => void watchThreadWithBot(state.thread))} /> : null}
      {watchAvailable() && !archived ? <MenuItem icon={<Bot className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('watch.delegate')} disabled={busy} onClick={() => run(() => openSessionWatch({ threadId: state.thread.id }))} /> : null}
      <MenuItem icon={<ScrollText className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('summarizeSession')} disabled={busy} onClick={() => run(onSummarize)} />
      <MenuItem icon={<Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('sidebarThreadPrune')} disabled={busy || archived} onClick={() => run(onPrune)} />
      <MenuItem
        icon={<ClipboardCopy className="h-3.5 w-3.5" strokeWidth={1.9} />}
        label={t('sidebarThreadCopyId')}
        title={state.thread.id}
        disabled={!state.thread.id.trim()}
        onClick={() => run(onCopyId)}
      />
      <MenuItem
        icon={archived ? <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.9} /> : <Archive className="h-3.5 w-3.5" strokeWidth={1.9} />}
        label={archived ? t('sidebarThreadRestore') : t('sidebarThreadArchive')}
        disabled={busy}
        onClick={() => run(archived ? onRestore : onArchive)}
      />
      <div className="my-1 h-px bg-ds-border-muted" />
      <MenuItem icon={<Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('sidebarThreadDelete')} disabled={busy} danger onClick={() => run(onDelete)} />
    </SidebarContextMenuSurface>
  )
}

export function WorkspaceContextMenu({
  state,
  onClose,
  onNewThread,
  onNewFolder,
  onOpenInSystem,
  onArchiveThreads,
  onRemove,
  archiveDisabled,
  t
}: {
  state: WorkspaceContextMenuState
  onClose: () => void
  onNewThread: () => void
  onNewFolder: () => void
  onOpenInSystem: () => void
  onArchiveThreads: () => void
  onRemove: () => void
  archiveDisabled: boolean
  t: Translate
}): ReactElement {
  const run = (action: () => void): void => {
    onClose()
    action()
  }
  return (
    <SidebarContextMenuSurface
      ariaLabel={state.workspacePath}
      className="ds-workspace-context-menu min-w-[230px]"
      x={state.x}
      y={state.y}
    >
      <MenuItem icon={<Plus className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('sidebarWorkspaceNewThread')} disabled={false} onClick={() => run(onNewThread)} />
      <MenuItem icon={<FolderPlus className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('sidebarFolderCreate')} disabled={false} onClick={() => run(onNewFolder)} />
      <MenuItem icon={<Folder className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('codeProjectManageTitle')} disabled={false} onClick={() => run(() => openCodeProjectManage(state.workspacePath))} />
      <MenuItem icon={<ExternalLink className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('sidebarWorkspaceOpenInSystem')} disabled={false} onClick={() => run(onOpenInSystem)} />
      <MenuItem icon={<Archive className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('sidebarWorkspaceArchiveThreads')} disabled={archiveDisabled} onClick={() => run(onArchiveThreads)} />
      <div className="my-1 h-px bg-ds-border-muted" />
      <MenuItem icon={<Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} />} label={t('sidebarWorkspaceRemove')} disabled={false} danger onClick={() => run(onRemove)} />
    </SidebarContextMenuSurface>
  )
}

export function FolderContextMenu({
  state,
  onClose,
  onNewThread,
  onNewFolder,
  onRename,
  onDelete,
  t
}: {
  state: FolderContextMenuState
  onClose: () => void
  onNewThread: () => void
  onNewFolder: () => void
  onRename: () => void
  onDelete: () => void
  t: Translate
}): ReactElement {
  const run = (action: () => void): void => {
    onClose()
    action()
  }
  return (
    <SidebarContextMenuSurface
      ariaLabel={state.folder.name}
      className="ds-folder-context-menu min-w-[190px]"
      x={state.x}
      y={state.y}
    >
      <MenuItem
        icon={<Plus className="h-3.5 w-3.5" strokeWidth={1.9} />}
        label={t('sidebarWorkspaceNewThread')}
        disabled={false}
        onClick={() => run(onNewThread)}
      />
      <MenuItem
        icon={<FolderPlus className="h-3.5 w-3.5" strokeWidth={1.9} />}
        label={t('sidebarFolderCreateChild')}
        disabled={false}
        onClick={() => run(onNewFolder)}
      />
      <div className="my-1 h-px bg-ds-border-muted" />
      <MenuItem
        icon={<PencilLine className="h-3.5 w-3.5" strokeWidth={1.9} />}
        label={t('sidebarFolderRename')}
        disabled={false}
        onClick={() => run(onRename)}
      />
      <div className="my-1 h-px bg-ds-border-muted" />
      <MenuItem
        icon={<Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} />}
        label={t('sidebarFolderDelete')}
        disabled={false}
        danger
        onClick={() => run(onDelete)}
      />
    </SidebarContextMenuSurface>
  )
}

export function SidebarActionDialog({
  state,
  onClose,
  onConfirm,
  t
}: {
  state: SidebarActionDialogState
  onClose: () => void
  onConfirm: () => void
  t: Translate
}): ReactElement {
  const cancel = useRef<HTMLButtonElement>(null)
  const Icon = state.danger ? Trash2 : state.confirmLabel === t('sidebarThreadArchiveConfirmButton') ? Archive : ScrollText
  useEscapeToClose(onClose, state.submitting)
  useLayoutEffect(() => {
    const previous = document.activeElement
    cancel.current?.focus()
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus() }
  }, [])
  return (
    <SidebarOverlayPortal>
      <div
        role={state.danger ? 'alertdialog' : 'dialog'} aria-modal="true"
        aria-labelledby="sidebar-action-dialog-title" aria-describedby="sidebar-action-dialog-description"
        className="ds-no-drag fixed inset-0 z-[1000] flex items-center justify-center bg-slate-950/28 p-4 backdrop-blur-[2px] dark:bg-black/45"
        onMouseDown={state.submitting ? undefined : onClose}
        onKeyDown={event => {
          if (event.key !== 'Tab') return
          const buttons = event.currentTarget.querySelectorAll('button:not(:disabled)')
          const first = buttons[0] as HTMLButtonElement | undefined
          const last = buttons[buttons.length - 1] as HTMLButtonElement | undefined
          if (!first || event.target === (event.shiftKey ? first : last)) {
            event.preventDefault()
            if (event.shiftKey) last?.focus()
            else first?.focus()
          }
        }}
      >
        <div
          onMouseDown={(event) => event.stopPropagation()}
          className="flex max-h-full w-full max-w-[460px] flex-col overflow-hidden rounded-[22px] border border-ds-border bg-[var(--surface-3)] text-ds-ink shadow-[0_24px_70px_-14px_#0d1c3934,0_6px_20px_#0d1c390d] [--pad:26px] max-[472px]:[--pad:18px] [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-offset-2 [&_button:focus-visible]:outline-accent [&_button:disabled]:opacity-50"
        >
          <div className="flex min-h-[50px] shrink-0 items-center gap-2.5 px-[var(--pad)] pt-2 text-[13px] text-ds-muted">
            <span className="flex items-center gap-2 border-r border-ds-border pr-2.5 font-semibold"><ScrollText size={17} />Kun</span>
            {t('sidebarThreadsLabel')}
            <button type="button" disabled={state.submitting} onClick={onClose} aria-label={t('cancel')}
              className="-mr-1 ml-auto grid size-[30px] place-items-center rounded-[9px] hover:bg-ds-hover"><X size={18} /></button>
          </div>
          <div className="flex min-h-0 items-start gap-[15px] overflow-auto px-[var(--pad)] pt-3.5 pb-6 max-[380px]:flex-col">
            <div className={`grid size-11 shrink-0 place-items-center rounded-[13px] ${state.danger
              ? 'bg-[#fff0ef] text-[#c92a2a] dark:bg-[#462928] dark:text-[#ff9188]'
              : 'bg-[#eaf3ff] text-[#1169c8] dark:bg-[#213550] dark:text-[#86bfff]'}`}><Icon size={24} strokeWidth={1.7} /></div>
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <h2 id="sidebar-action-dialog-title" className="text-[21px] leading-[1.4] font-semibold tracking-[-.35px] max-[472px]:text-[18px]">{state.title}</h2>
              <div id="sidebar-action-dialog-description" className="mt-2 text-[14px] leading-[23px] text-ds-muted">
                <p>{state.description}</p>
                {state.detail && <p className="mt-1 whitespace-pre-wrap">{state.detail}</p>}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-2.5 border-t border-ds-border-muted px-[var(--pad)] pt-4 pb-5 text-[14px] font-medium [&_button]:min-h-[38px] [&_button]:rounded-[11px] [&_button]:px-[18px] max-[472px]:[&_button]:flex-auto">
            <button ref={cancel} type="button" disabled={state.submitting} onClick={onClose} className="min-w-20 border border-ds-border bg-ds-card hover:bg-ds-hover">{t('cancel')}</button>
            <button type="button" disabled={state.submitting} onClick={onConfirm}
              className={`min-w-[92px] text-white transition hover:brightness-95 ${state.danger
                ? 'bg-[#c92a2a] dark:bg-[#ff8981] dark:text-[#38100e]'
                : 'bg-[#096bdc] dark:bg-[#74b4ff] dark:text-[#071f3e]'}`}>
              {state.submitting ? t('loading') : state.confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </SidebarOverlayPortal>
  )
}

function DialogActions({
  submitting,
  confirmDisabled,
  confirmLabel,
  onClose,
  t
}: {
  submitting: boolean
  confirmDisabled: boolean
  confirmLabel: string
  onClose: () => void
  t: Translate
}): ReactElement {
  return (
    <div className="mt-5 flex justify-end gap-2">
      <button type="button" disabled={submitting} onClick={onClose} className="rounded-xl border border-ds-border bg-ds-card px-3 py-2 text-[13px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-wait disabled:opacity-60">{t('cancel')}</button>
      <button type="submit" disabled={confirmDisabled} className="rounded-xl bg-accent px-3 py-2 text-[13px] font-semibold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-55">
        {submitting ? t('loading') : confirmLabel}
      </button>
    </div>
  )
}

function MenuItem({
  icon,
  label,
  disabled,
  title,
  danger = false,
  onClick
}: {
  icon: ReactElement
  label: string
  disabled: boolean
  title?: string
  danger?: boolean
  onClick: () => void
}): ReactElement {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      title={title}
      className={`flex min-h-[30px] w-full items-center gap-2 rounded-lg px-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
        danger
          ? 'text-red-600 hover:bg-red-500/10 dark:text-red-300 dark:hover:bg-red-400/15'
          : 'text-ds-ink hover:bg-ds-hover dark:hover:bg-white/[0.08]'
      }`}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center text-current opacity-80">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  )
}

function useEscapeToClose(onClose: () => void, disabled: boolean): void {
  useEffect(() => {
    if (disabled) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [disabled, onClose])
}
