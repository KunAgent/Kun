import { useState, type ReactElement } from 'react'
import { ChevronDown, ChevronRight, FlaskConical } from 'lucide-react'
import type { GenUiWidgetRef } from '../../../../../kun/src/contracts/gen-ui'
import { GenUiSurface } from '../../app-surfaces/gen-ui/GenUiSurface'

// A restored transcript may contain many historical widgets. Only mount a
// guest for a card the user opens, never for a receipt or model-supplied HTML.
export function CanvasWidget({ threadId, widget, zh }: {
  threadId: string; widget: GenUiWidgetRef; zh: boolean
}): ReactElement {
  const [open, toggle] = useState(false)
  const Chevron = open ? ChevronDown : ChevronRight
  return <section className="ic-live-card" data-gen-ui-widget={widget.widgetId}>
    <button type="button" aria-expanded={open} onClick={() => toggle(!open)}>
      <FlaskConical /><strong>{widget.title}</strong>{open ? (zh ? '收起' : 'Close') : (zh ? '打开交互卡' : 'Open card')}<Chevron />
    </button>
    {open && <GenUiSurface canvas threadId={threadId} widgetId={widget.widgetId} title={widget.title} />}
  </section>
}
