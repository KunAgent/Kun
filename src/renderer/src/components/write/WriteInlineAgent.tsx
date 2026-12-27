import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { writeFocusModeFloatingLayerClassName } from '../../write/write-focus-mode'
import { inlineAgentPlacement, type WriteInlineAgentPlacement, type WriteInlineAgentPosition } from './write-workspace-view-utils'
import { SelectionMenu } from './selection-menu/SelectionMenu'
import { WorkReadSelection } from './selection-menu/WorkReadSelection'
import { PaperTranslateCard } from '../paper/reader/PaperTranslateCard'
import { selectedPdfSentence } from '../paper/reader/paper-sentence'
import type { SelectionMenuProps } from './selection-menu/menu-types'
import './work-reading.css'

export function WriteInlineAgent({ action, preferAbove = false, pdfText, readingText, ...props }: SelectionMenuProps & {
  action: WriteInlineAgentPosition; preferAbove?: boolean; pdfText?: string; readingText?: string
}): ReactElement {
  const translationText = pdfText || readingText
  const reading = props.readingActions && !props.imageMode
  const selectionKey = JSON.stringify([translationText, action.anchorLeft, action.anchorTop])
  const menuRef = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<(WriteInlineAgentPlacement & { width: number }) | null>(null)
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const measure = (): void => {
      const width = reading ? Math.min(360, Math.max(0, window.innerWidth / action.coordinateScale - 32)) : action.width
      const anchor = reading ? { ...action, width, left: (action.anchorLeft + action.anchorRight - width) / 2 } : action
      setPlacement({ width, ...inlineAgentPlacement(anchor, {
        menuHeight: el.scrollHeight, viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight, preferAbove
      }) })
    }
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    // Measure unconstrained content so opening More can move the strip above
    // the selection even when the previous placement capped the outer height.
    observer?.observe(el)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [action, preferAbove, reading])
  return (
    <div className={`write-selection-menu ${writeFocusModeFloatingLayerClassName(props.focusMode ?? false, 'z-50')}`}
      data-selection-ignore="true" data-origin={placement?.origin ?? 'top-center'}
      style={{ left: placement?.left ?? action.left, top: placement?.top ?? action.anchorBottom,
        width: placement?.width ?? action.width, maxHeight: placement?.maxHeight,
        overflowY: placement?.constrained ? 'auto' : 'visible',
        transformOrigin: placement?.origin.replace('-', ' '), visibility: placement ? 'visible' : 'hidden' }}>
      <div ref={menuRef} className="write-selection-menu-content">
        {reading ? <WorkReadSelection {...props} key={selectionKey} text={translationText} pdf={Boolean(pdfText)}>
          <SelectionMenu {...props} editEnabled={false} formattingEnabled={false} />
        </WorkReadSelection> : <>
          {translationText && <div className="mb-1 border-b border-ds-border-muted px-1 pb-1">
            <PaperTranslateCard key={selectionKey}
              text={translationText} sentence={pdfText ? selectedPdfSentence(pdfText) : undefined} manualOnly={!pdfText} />
          </div>}
          <SelectionMenu {...props} />
        </>}
      </div>
    </div>
  )
}
