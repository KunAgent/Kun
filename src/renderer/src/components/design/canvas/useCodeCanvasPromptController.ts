import { useTranslation } from 'react-i18next'
import type { RightPanelMode } from '../../chat/WorkbenchTopBar'
import { BUILTIN_RIGHT_PANEL_IDS } from '../../../extensions/contribution-ids'
import {
  composerReasoningEffortRequestValue,
  type ComposerReasoningEffort
} from '../../chat/FloatingComposerModelPicker'
import { useChatStore } from '../../../store/chat-store'
import type { SendMessageOverrides } from '../../../store/chat-store-types'
import {
  peekLastCanvasOpErrors,
  consumeLastCanvasOpErrors
} from '../../../design/canvas/apply-shape-ops'
import {
  codeCanvasErrorKey,
  resolveCodeCanvasEngine
} from '../../../design/canvas/code-canvas'
import { useCanvasSelectionStore } from '../../../design/canvas/canvas-selection-store'
import { useCanvasShapeStore } from '../../../design/canvas/canvas-shape-store'
import { useCanvasViewportStore } from '../../../design/canvas/canvas-viewport-store'
import { buildCodeCanvasSendOverrides } from '../../../design/design-turn-dispatch'
import { useDesignWorkspaceStore } from '../../../design/design-workspace-store'
import { buildCodeCanvasOutboundText } from '../../../design/canvas/code-canvas-outbound'
import type { DesignHtmlElementContext } from '../../../design/design-composer-context'

export type CodeCanvasSendMessage = (
  text: string,
  mode?: string,
  overrides?: SendMessageOverrides
) => Promise<boolean>

export type CodeCanvasPromptControllerOptions = {
  rightPanelMode: RightPanelMode | null
  setRightPanelMode: (mode: RightPanelMode | null) => void
  activeCodeCanvasWorkspace: string
  activeThreadId: string | null
  composerReasoningEffort: ComposerReasoningEffort
  sendMessage: CodeCanvasSendMessage
  setError: (error: string | null) => void
  /** Component picked inside an HTML board on the Code whiteboard. */
  htmlElementContext?: DesignHtmlElementContext | null
}

export type CodeCanvasOutboundPromptInput = {
  baseText: string
  canvasBrief: string
}

export function useCodeCanvasPromptController({
  rightPanelMode,
  setRightPanelMode,
  activeCodeCanvasWorkspace,
  activeThreadId,
  composerReasoningEffort,
  sendMessage,
  setError,
  htmlElementContext
}: CodeCanvasPromptControllerOptions) {
  const { t } = useTranslation()

  async function buildCodeCanvasOutboundPrompt({
    baseText,
    canvasBrief
  }: CodeCanvasOutboundPromptInput): Promise<string> {
    if (rightPanelMode !== BUILTIN_RIGHT_PANEL_IDS.canvas) setRightPanelMode(BUILTIN_RIGHT_PANEL_IDS.canvas)
    return buildCodeCanvasOutboundText({
      baseText,
      canvasBrief,
      workspaceRoot: activeCodeCanvasWorkspace,
      threadId: activeThreadId,
      currentDocument: useCanvasShapeStore.getState().document,
      currentDocumentKey: useCanvasShapeStore.getState().documentKey,
      selectedIds: useCanvasSelectionStore.getState().selectedIds,
      viewBox: useCanvasViewportStore.getState().vbox,
      designContext: useDesignWorkspaceStore.getState().designContext,
      htmlElementContext,
      peekLastErrors: peekLastCanvasOpErrors
    })
  }

  async function sendCodeCanvasPrompt(
    value: string,
    options?: { displayText?: string }
  ): Promise<void> {
    const text = value.trim()
    if (!text) return
    if (!activeCodeCanvasWorkspace.trim()) {
      setError(t('workspaceRequiredToCreateThread'))
      return
    }
    const outboundText = await buildCodeCanvasOutboundPrompt({
      baseText: text,
      canvasBrief: text
    })
    const reasoningEffort = composerReasoningEffortRequestValue(composerReasoningEffort)
    const canvasEngine = activeThreadId
      ? await resolveCodeCanvasEngine(activeCodeCanvasWorkspace, activeThreadId)
      : 'kun'
    if (useChatStore.getState().activeThreadId !== activeThreadId) return
    const admitted = await sendMessage(outboundText, 'agent', buildCodeCanvasSendOverrides({
      expectedThreadId: activeThreadId ?? undefined,
      ...(options?.displayText ? { displayText: options.displayText } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      canvasEngine
    }))
    if (admitted && activeThreadId) {
      consumeLastCanvasOpErrors(codeCanvasErrorKey(activeCodeCanvasWorkspace, activeThreadId))
    }
  }

  return {
    buildCodeCanvasOutboundPrompt,
    sendCodeCanvasPrompt
  }
}
