import { lazy, Suspense, useRef, useState, type ReactElement } from 'react'
import { Blocks, BookOpen, ChevronDown, Library, Palette, Shapes } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCanvasViewportStore } from '../../../design/canvas/canvas-viewport-store'
import { useCanvasShapeStore } from '../../../design/canvas/canvas-shape-store'
import { useProjectDesignSystemStore } from '../../../design/canvas/project-design-system-store'
import { openCanvasInspectorTab } from '../../../design/canvas/canvas-inspector-store'
import { insertCanvasIcon } from '../../../design/canvas/canvas-icon-insert'
import { CANVAS_CHROME_MENU, CanvasChromeMenuItem, canvasChromeButtonClass } from './chrome/canvas-chrome-primitives'

const Icons = lazy(() => import('../DesignIconPicker'))
const LibraryDialog = lazy(() => import('./CanvasResourceLibrary'))
type Resource = 'icons' | 'patterns' | 'styles'

type Props = { iconOnly?: boolean; open: boolean; compact: boolean; onToggle: () => void; onClose: () => void }

export function CanvasResources({ iconOnly, open, compact, onToggle, onClose }: Props): ReactElement {
  const { t } = useTranslation('common')
  const trigger = useRef<HTMLButtonElement>(null)
  const revision = useCanvasShapeStore(s => s.documentLoadRevision)
  const showLabel = useCanvasViewportStore(s => !iconOnly && s.containerWidth >= 440)
  const [dialog, setDialog] = useState<{ kind: Resource; revision: number } | null>(null)
  const active = dialog?.revision === revision ? dialog.kind : null
  const show = (kind: Resource): void => {
    onClose()
    trigger.current?.focus()
    setDialog({ kind, revision })
  }
  const dismiss = (): void => setDialog(null)
  const system = (): void => {
    onClose()
    const project = useProjectDesignSystemStore.getState()
    if (project.document) project.setInspectorOpen(true)
    else openCanvasInspectorTab('tweaks')
  }
  return <div className="relative flex items-center" data-canvas-resources="true">
    <button type="button" ref={trigger} onClick={onToggle} aria-haspopup="menu" aria-expanded={open}
      className={`${canvasChromeButtonClass(open || Boolean(active), compact)} ${showLabel ? 'min-w-max gap-1 px-2 text-xs font-medium' : ''}`}
      title={t('canvasResources')} aria-label={t('canvasResources')}>
      <Library size={16} strokeWidth={1.9} />
      {showLabel && <>{t('canvasResources')}<ChevronDown size={12} /></>}
    </button>
    {open && <div role="menu" aria-label={t('canvasResources')} className={`${CANVAS_CHROME_MENU} left-0 top-full mt-2 w-52`}
      onKeyDown={event => { if (event.key === 'Escape') trigger.current?.focus() }}>
      <div className="px-2 py-1 text-[11px] font-medium text-ds-muted">{t('canvasResources')}</div>
      <CanvasChromeMenuItem icon={<Shapes size={15} />} label={t('designIcons')} onSelect={() => show('icons')} />
      <CanvasChromeMenuItem icon={<Blocks size={15} />} label={t('canvasPatterns')} onSelect={() => show('patterns')} />
      <CanvasChromeMenuItem icon={<Palette size={15} />} label={t('designStyle')} onSelect={() => show('styles')} />
      <CanvasChromeMenuItem icon={<BookOpen size={15} />} label={t('designAgentSystem')} onSelect={system} />
    </div>}
    {active && <Suspense fallback={null}>
      {active === 'icons'
        ? <Icons label={t('canvasResources')} target="canvas" onClose={dismiss}
            onApply={async (svg, id, size) => insertCanvasIcon(revision, svg, id, size)} />
        : <LibraryDialog kind={active} onClose={dismiss} />}
    </Suspense>}
  </div>
}
