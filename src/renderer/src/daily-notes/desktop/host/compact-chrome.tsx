import type { ReactNode } from 'react'
import {
  CompactToolbar,
  type CloudAction,
  type CloudCapabilities,
  type CompactToolbarViewMode
} from '../../compact-toolbar'
import { compactChromeActions, type NoteSurface } from './capabilities'
import { localSaveStatus, type CloudStatusLike } from './cloud-input'

/**
 * Real narrow-window chrome for the notebook.
 *
 * The host resolves every operation against a capability first; whatever is
 * missing stays `undefined`, so the toolbar renders no dead button. A failed
 * window-mode switch arrives as `notice` instead of a silent no-op.
 */
export type CompactChromeModel = {
  locale: string
  surface: NoteSurface
  dateLabel: string
  selectedDay: string
  today: string
  viewMode: CompactToolbarViewMode
  originalOpen?: boolean
  detailOpen?: boolean
  busy: boolean
  page?: { status?: string } | null
  cloud: CloudStatusLike | null
  cloudError?: unknown
  configuringCloud?: boolean
  capabilities: CloudCapabilities
  pinned: boolean
  canPin: boolean
  canDock: boolean
  datePicker?: ReactNode
  dockedControls?: ReactNode
  notice?: string | null
  operations: {
    onDockToWorkbench?: () => void
    onOpenDesktop?: () => void
    onCollapseQuickNote?: () => void
    onTogglePin?: () => void
  }
  onPreviousDay?: () => void
  onNextDay?: () => void
  onToday?: () => void
  onSelectView?: (mode: CompactToolbarViewMode) => void
  onOpenOriginalNote?: () => void
  onOpenDidaSync?: () => void
  didaSyncIndicator?: { phase: string; conflicts: number; label: string }
  onCloudAction?: (action: CloudAction) => void
}

export function CompactNoteChrome(model: CompactChromeModel) {
  const operations = compactChromeActions({
    surface: model.surface,
    canDock: model.canDock,
    onDockToWorkbench: model.operations.onDockToWorkbench,
    canExpand: Boolean(model.operations.onOpenDesktop),
    onOpenDesktop: model.operations.onOpenDesktop,
    canCollapse: Boolean(model.operations.onCollapseQuickNote),
    onCollapseQuickNote: model.operations.onCollapseQuickNote,
    canPin: model.canPin,
    onTogglePin: model.operations.onTogglePin
  })
  return (
    <>
      <CompactToolbar
        locale={model.locale}
        surface={model.surface}
        dateLabel={model.dateLabel}
        selectedDay={model.selectedDay}
        today={model.today}
        viewMode={model.viewMode}
        originalOpen={model.originalOpen}
        detailOpen={model.detailOpen}
        pinned={model.pinned}
        canPin={model.canPin}
        busy={model.busy}
        localSave={localSaveStatus(model.page)}
        cloud={{ status: model.cloud, error: model.cloudError }}
        cloudCapabilities={model.capabilities}
        datePicker={model.datePicker}
        dockedControls={model.dockedControls}
        {...operations}
        onPreviousDay={model.onPreviousDay}
        onNextDay={model.onNextDay}
        onToday={model.onToday}
        onSelectView={model.onSelectView}
        onOpenOriginalNote={model.onOpenOriginalNote}
        onOpenDidaSync={model.onOpenDidaSync}
        didaSyncIndicator={model.didaSyncIndicator}
        onCloudAction={model.onCloudAction}
      />
    </>
  )
}
