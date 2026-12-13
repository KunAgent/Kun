import { useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import { useChatStore } from '../../store/chat-store'
import { ComposerSourcePicker } from './ComposerSourcePicker'
import { useComposerSources } from './use-composer-sources'
import { sourceChange } from './composer-source-picker-logic'
import type { ComposerSource } from './composer-source-types'
import type { FloatingComposerRenderContext } from './floating-composer-view-context'

type UndoSelection = {
  previousId: string
  previousModel: string
  selectedId: string
  selectedModel: string
  label: string
  route: string
  context: string
  submission: number
}

function routeSnapshot(state: ReturnType<typeof useChatStore.getState>): string {
  return JSON.stringify([
    state.route, state.activeThreadId, state.workspaceRoot, state.adeDraftRevision,
    state.composerHarnessId, state.composerCredentialMode, state.composerProviderId,
    state.composerModel, state.composerGatewayBinding
  ])
}

function preserveEditorSelection(editor: RefObject<HTMLTextAreaElement | null>): () => void {
  if (!editor.current) return () => {}
  const { value, selectionStart, selectionEnd, selectionDirection } = editor.current
  return () => {
    const field = editor.current
    if (!field || field.value !== value) return
    field.focus({ preventScroll: true })
    field.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
  }
}

export function ComposerSourceControl({ context }: { context: FloatingComposerRenderContext }): ReactElement {
  const [open, setOpen] = useState(false)
  const [undo, setUndo] = useState<UndoSelection | null>(null)
  const route = useChatStore(routeSnapshot)
  const { sources, currentId, select } = useComposerSources({ context, open })
  const model: string = context.composerModel ?? ''
  const disabled = !context.canChangeModel || Boolean(context.composerInterrupt) || context.draft.composing
  const submission = context.sourceSubmitRevision.current as number
  const editorScope = (surface = context.taskSurface): string =>
    JSON.stringify([surface, context.effectiveWorkspaceRoot, context.composerPersonaId, context.compact])
  const undoContext = editorScope()
  const pickerKey = JSON.stringify([route, model, context.rawProviderId, context.adeComposer?.harnessId, undoContext, disabled])
  const mounted = useRef(false)
  const live = useRef({ pickerKey, sources, currentId, model, disabled, select })
  const openedRoute = useRef<string | null>(null)
  const confirming = useRef<string | null>(null)
  const focusFrame = useRef<number | null>(null)
  const onConfirmingChange = context.onSourceConfirmingChange as (confirming: boolean) => void

  useLayoutEffect(() => {
    live.current = { pickerKey, sources, currentId, model, disabled, select }
  }, [pickerKey, sources, currentId, model, disabled, select])

  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (focusFrame.current != null) window.cancelAnimationFrame(focusFrame.current)
    }
  }, [])

  useLayoutEffect(() => {
    setOpen(false)
    return () => {
      openedRoute.current = null
      if (confirming.current !== null) {
        confirming.current = null
        onConfirmingChange(false)
      }
    }
  }, [pickerKey, onConfirmingChange])

  const visibleUndo = undo && undo.submission === submission && undo.route === route && undo.context === undoContext &&
    undo.selectedId === currentId && undo.selectedModel === model ? undo : null
  useLayoutEffect(() => {
    if (undo && !visibleUndo) setUndo(null)
  }, [undo, visibleUndo])

  const isCurrent = (): boolean => mounted.current && live.current.pickerKey === pickerKey &&
    routeSnapshot(useChatStore.getState()) === route
  const restoreEditor = (restore: () => void): void => {
    if (focusFrame.current != null) window.cancelAnimationFrame(focusFrame.current)
    const nextRoute = routeSnapshot(useChatStore.getState())
    focusFrame.current = window.requestAnimationFrame(() => {
      focusFrame.current = null
      if (mounted.current && !live.current.disabled && routeSnapshot(useChatStore.getState()) === nextRoute) restore()
    })
  }
  const selectSource = (requested: ComposerSource, requestedModel: string): boolean => {
    if (!isCurrent() || live.current.disabled || openedRoute.current !== route) return false
    const latest = live.current
    const source = latest.sources.find((entry) => entry.id === requested.id)
    if (!source || source.disabledReason || !source.models.includes(requestedModel) ||
      source.harnessId !== requested.harnessId || source.groupId !== requested.groupId ||
      source.presetId !== requested.presetId || (source.id === latest.currentId && requestedModel === latest.model)) return false
    const previous = latest.sources.find((entry) => entry.id === latest.currentId)
    if ((confirming.current !== null && confirming.current !== latest.currentId) ||
      (sourceChange(previous, latest.model, source, requestedModel).confirm && confirming.current === null)) return false
    const restore = preserveEditorSelection(context.draft.textareaRef)
    if (!latest.select(source, requestedModel)) return false
    const nextRoute = routeSnapshot(useChatStore.getState())
    // The existing Agent selection path moves non-write Agent switches to Code.
    const nextContext = source.harnessId !== context.adeComposer?.harnessId &&
      !context.agentSwitcher && context.onTaskSurfaceChange ? editorScope('code') : undoContext
    setUndo(previous && !previous.disabledReason && previous.models.includes(latest.model) ? {
      previousId: previous.id, previousModel: latest.model, selectedId: source.id, selectedModel: requestedModel,
      label: source.label, route: nextRoute, context: nextContext, submission
    } : null)
    restoreEditor(restore)
    return true
  }
  const restoreSource = (entry: UndoSelection): void => {
    if (!isCurrent() || live.current.disabled || context.sourceSubmitRevision.current !== entry.submission) return
    const latest = live.current
    if (latest.currentId !== entry.selectedId || latest.model !== entry.selectedModel) return
    const previous = latest.sources.find((source) => source.id === entry.previousId)
    if (!previous || previous.disabledReason || !previous.models.includes(entry.previousModel)) return
    const restore = preserveEditorSelection(context.draft.textareaRef)
    if (!latest.select(previous, entry.previousModel)) return
    setUndo(null)
    restoreEditor(restore)
  }

  return (
    <div className="min-w-0 max-w-full shrink-0" data-composer-source-control>
      <ComposerSourcePicker
        key={pickerKey}
        sources={sources}
        currentId={currentId}
        model={model}
        compact={context.compact}
        disabled={disabled}
        onOpenChange={(next) => {
          if (!isCurrent()) return
          openedRoute.current = next ? route : null
          setOpen(next)
        }}
        onConfirmingChange={(next) => {
          if (!isCurrent() || (next && (live.current.disabled || openedRoute.current !== route))) return
          confirming.current = next ? live.current.currentId : null
          onConfirmingChange(next)
        }}
        onSelect={selectSource}
        onManage={context.onConfigureProviders}
        undo={visibleUndo ? {
          label: visibleUndo.label,
          restore: () => restoreSource(visibleUndo),
          dismiss: () => { if (isCurrent()) setUndo((entry) => entry === visibleUndo ? null : entry) }
        } : undefined}
      />
    </div>
  )
}
