import type { RefObject } from 'react'
import {
  AlertTriangle, Check, Cloud, CloudOff, History, Pause, RefreshCw, Save, Shield, X
} from 'lucide-react'
import type { CompactToolbarCopy } from './copy'
import type { CloudAction, CompactCloudView } from './cloud-status'

type Props = {
  id: string
  view: CompactCloudView
  copy: CompactToolbarCopy
  panelRef?: RefObject<HTMLDivElement | null>
  onAction: (action: CloudAction) => void
  onClose: () => void
}

function PhaseIcon({ view }: { view: CompactCloudView }) {
  if (view.phase === 'synced') return <Check size={16} aria-hidden />
  if (view.tone === 'danger' || view.tone === 'warning') return <AlertTriangle size={16} aria-hidden />
  if (view.phase === 'reading' || view.phase === 'enabling' || view.phase === 'syncing') {
    return <RefreshCw size={16} className="ct-spin" aria-hidden />
  }
  if (view.phase === 'off' || view.phase === 'signed-out') return <CloudOff size={16} aria-hidden />
  return <Cloud size={16} aria-hidden />
}

function ActionIcon({ action }: { action: CloudAction }) {
  if (action.kind === 'enable') return <Cloud size={15} aria-hidden />
  if (action.kind === 'pause') return <Pause size={15} aria-hidden />
  if (action.kind === 'recovery') return <History size={15} aria-hidden />
  if (action.kind === 'privacy') return <Shield size={15} aria-hidden />
  if (action.kind === 'retry-status') return <RefreshCw size={15} aria-hidden />
  return action.keepLocal === true ? <Save size={15} aria-hidden /> : <Cloud size={15} aria-hidden />
}

/**
 * Presentational sync dialog. It only emits the action the user clicked;
 * opening or polling the dialog can never enable sync or upload a queue.
 */
export function SyncStatusPopover({ id, view, copy, panelRef, onAction, onClose }: Props) {
  const titleId = `${id}-title`
  return (
    <div
      className="ct-popover"
      id={id}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      ref={panelRef}
      data-phase={view.phase}
      data-tone={view.tone}
    >
      <div className="ct-pop-head">
        <span className="ct-pop-mark"><PhaseIcon view={view} /></span>
        <div className="ct-pop-heading">
          <h2 id={titleId}>{view.title}</h2>
          <span className="ct-pop-badge">{view.badge}</span>
        </div>
        <button type="button" className="ct-icon ct-pop-close" aria-label={copy.toolbar.closeSync} onClick={onClose}>
          <X size={15} aria-hidden />
        </button>
      </div>

      <p className="ct-pop-summary" aria-live="polite">{view.summary}</p>
      {view.lastSyncLabel && <p className="ct-pop-last">{view.lastSyncLabel}</p>}
      {view.omittedNote && <p className="ct-pop-note">{view.omittedNote}</p>}

      {view.conflict && (
        <div className="ct-conflict" role="group" aria-label={copy.cloud.conflictGroup}>
          <div className="ct-conflict-side">
            <h3>{view.conflict.localHeading}</h3>
            <pre>{view.conflict.local}</pre>
          </div>
          <div className="ct-conflict-side">
            <h3>{view.conflict.cloudHeading}</h3>
            <pre>{view.conflict.cloud}</pre>
          </div>
          {view.conflict.remaining > 0 && (
            <p className="ct-conflict-more">{copy.cloud.conflictMore(view.conflict.remaining)}</p>
          )}
        </div>
      )}

      {view.optInNote && <p className="ct-pop-optin">{view.optInNote}</p>}

      {view.actions.length > 0 && (
        <div className="ct-pop-actions" role="group" aria-label={copy.cloud.actionsGroup}>
          {view.actions.map(action => (
            <button
              key={`${action.kind}-${action.opId ?? ''}-${String(action.keepLocal ?? '')}`}
              type="button"
              className={`ct-action is-${action.tone}`}
              onClick={() => onAction(action)}
            >
              <ActionIcon action={action} />
              <span>{action.label}</span>
            </button>
          ))}
        </div>
      )}

      {view.privacy.length > 0 && (
        <div className="ct-privacy">
          <h3>{copy.cloud.privacyHeading}</h3>
          {view.privacy.map(line => <p key={line}>{line}</p>)}
        </div>
      )}
    </div>
  )
}
