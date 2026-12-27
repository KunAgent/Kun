import { lazy, Suspense, useCallback, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent } from 'react'
import { Eye } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WorkspaceEntry } from '@shared/workspace-file'
import { useWorkFileBookmarks } from './work-file-peek-bookmarks'
import './work-file-peek.css'

const WorkFilePeekPanel = lazy(() => import('./WorkFilePeekPanel'))
const HOVER_DELAY = 160
const LEAVE_DELAY = 180

type Target = {
  workspaceRoot: string
  directory: string
  file: WorkspaceEntry
  row: HTMLElement
  trigger: 'hover' | 'keyboard' | 'click'
}

/** Shared by the tree: at most one pending intent and one mounted thumbnail. */
export function useWorkFilePeek(workspaceRoot: string | undefined, directory: string, disabled: boolean) {
  const { t } = useTranslation('common')
  const hasBookmark = useWorkFileBookmarks(workspaceRoot)
  const id = useId()
  const [target, setActive] = useState<Target | null>(null)
  const active = target && target.workspaceRoot === workspaceRoot && target.directory === directory ? target : null
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const card = useRef<HTMLElement>(null)
  const cancelTimers = useCallback(() => {
    clearTimeout(pending.current)
    clearTimeout(leaving.current)
    pending.current = undefined
  }, [])
  const dismiss = useCallback(() => {
    cancelTimers()
    setActive(null)
  }, [cancelTimers])
  const enabled = Boolean(workspaceRoot && !disabled)
  useLayoutEffect(() => {
    dismiss()
    if (!enabled) return
    const scroll = (event: Event): void => {
      if (!(event.target instanceof Node) || !card.current?.contains(event.target)) dismiss()
    }
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', dismiss)
    window.addEventListener('blur', dismiss)
    return () => {
      cancelTimers()
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('blur', dismiss)
    }
  }, [enabled, workspaceRoot, directory, cancelTimers, dismiss])

  const close = useCallback(() => {
    if (active && card.current?.contains(document.activeElement)) {
      active.row.querySelector<HTMLButtonElement>('.work-file-eye')?.focus({ preventScroll: true })
    }
    dismiss()
  }, [active, dismiss])
  useLayoutEffect(() => {
    if (!enabled) return
    const escape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return
      if (active) {
        event.preventDefault()
        event.stopPropagation()
        close()
      } else cancelTimers()
    }
    const outside = (event: Event): void => {
      const target = event.target as Node
      if (!card.current?.contains(target) && !active?.row.querySelector('.work-file-eye')?.contains(target)) dismiss()
    }
    document.addEventListener('keydown', escape, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      document.removeEventListener('keydown', escape, true)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [enabled, active, cancelTimers, close, dismiss])
  useLayoutEffect(() => {
    if (active && !active.row.isConnected) dismiss()
  })

  const leave = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return
    cancelTimers()
    if (active?.trigger === 'hover' && !card.current?.contains(document.activeElement)) {
      leaving.current = setTimeout(() => setActive(null), LEAVE_DELAY)
    }
  }
  const blur = (event: FocusEvent): void => {
    const next = event.relatedTarget
    if (!(next instanceof Node) || (!active?.row.querySelector('.work-file-eye')?.contains(next) && !card.current?.contains(next))) dismiss()
  }

  function forFile(file: WorkspaceEntry) {
    if (!workspaceRoot || !/\.(pdf|md|markdown|mdx)$/i.test(file.name)) return null
    const source = { workspaceRoot, directory, file }
    const open = active?.file.path === file.path
    const label = t('workFilePeekLabel', { name: file.name })
    const bookmark = hasBookmark(file.path)
      ? <span className="work-file-bookmark" role="img" aria-label={t('workFilePeekBookmark')} /> : null
    if (!enabled) return { bookmark }
    return {
      bookmark,
      events: {
        onDragStartCapture: dismiss,
        onClickCapture(event: React.MouseEvent<HTMLDivElement>) {
          if (!(event.target as Element).closest('.work-file-eye')) dismiss()
        }
      },
      eye: (
        <button type="button" className="ds-sidebar-icon-button ds-no-drag work-file-eye"
          aria-label={label} aria-expanded={open} aria-controls={open ? id : undefined}
          data-pinned={open && active.trigger === 'click' || undefined}
          onPointerEnter={(event) => {
            if (event.pointerType === 'touch' || event.buttons || (active && active.trigger !== 'hover')) return
            cancelTimers()
            if (open) return
            const row = event.currentTarget.closest<HTMLElement>('[data-work-tree-path]')
            pending.current = setTimeout(() => {
              if (row?.isConnected) setActive({ ...source, row, trigger: 'hover' })
            }, HOVER_DELAY)
          }}
          onPointerLeave={leave}
          onPointerCancel={leave}
          onFocus={(event) => {
            if (!event.currentTarget.matches(':focus-visible')) return
            const row = event.currentTarget.closest<HTMLElement>('[data-work-tree-path]')
            cancelTimers()
            if (row) setActive({ ...source, row, trigger: 'keyboard' })
          }}
          onBlur={blur}
          onMouseDown={(event) => event.preventDefault()}
          onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
            if (open && event.key === 'Tab' && !event.shiftKey && card.current) {
              event.preventDefault()
              card.current.querySelector('button')?.focus({ preventScroll: true })
            }
          }}
          onClick={(event) => {
            event.stopPropagation()
            cancelTimers()
            const row = event.currentTarget.closest<HTMLElement>('[data-work-tree-path]')
            if (!row) return
            const keyboard = event.detail === 0 && document.activeElement === event.currentTarget
            if (keyboard && open && card.current) {
              card.current.querySelector<HTMLButtonElement>('.work-file-peek-read')?.focus({ preventScroll: true })
            } else if (open && active.trigger === 'click') dismiss()
            else setActive({ ...source, row, trigger: keyboard ? 'keyboard' : 'click' })
          }}>
          <Eye size={15} strokeWidth={1.8} aria-hidden />
        </button>
      )
    }
  }

  const panel = enabled && workspaceRoot && active ? (
    <Suspense fallback={null}>
      <WorkFilePeekPanel key={active.file.path} id={id} card={card} row={active.row} file={active.file}
        workspaceRoot={workspaceRoot} onClose={close} onPointerEnter={cancelTimers} onPointerLeave={leave} onBlur={blur} />
    </Suspense>
  ) : null
  return { forFile, panel }
}
