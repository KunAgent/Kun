import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Clock, Eye, FolderUp, Mic, Moon, Send, Wifi } from 'lucide-react'
import { localKundivePlatform } from '../../kundive/platform'
import './whats-new-drive-previews.css'

export type WhatsNewDriveDestination = 'kundive' | 'scheduled-send' | 'remote-center'

function KundivePreview(): ReactElement {
  return (
    <div className="kun-wn-preview kun-wn-preview--kundive" aria-hidden="true">
      <div className="kun-wn-kd-stage">
        <div className="kun-wn-kd-capsule">
          <span className="kun-wn-kd-mic"><Mic size={9} strokeWidth={2.4} /></span>
          <span className="kun-wn-kd-wave">
            <i data-h="1" />
            <i data-h="2" />
            <i data-h="3" />
            <i data-h="2" />
            <i data-h="1" />
          </span>
          <span className="kun-wn-kd-live" />
        </div>
        <div className="kun-wn-kd-window">
          <div className="kun-wn-kd-bar">
            <span className="kun-wn-kd-dots"><b /><b /><b /></span>
            <span className="kun-wn-kd-mode"><Eye size={8} strokeWidth={2.3} /><i /></span>
          </div>
          <div className="kun-wn-kd-body">
            <div className="kun-wn-kd-target">
              <i />
              <em />
              <span className="kun-wn-kd-ring" />
            </div>
            <div className="kun-wn-kd-chips">
              <span data-active="true"><b /><i /></span>
              <span><b /><i /></span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function ScheduledSendPreview(): ReactElement {
  return (
    <div className="kun-wn-preview kun-wn-preview--schedule" aria-hidden="true">
      <div className="kun-wn-sc-popover">
        <div className="kun-wn-sc-head">
          <span className="kun-wn-sc-clock"><Clock size={9} strokeWidth={2.4} /></span>
          <i className="kun-wn-sc-title" />
          <span className="kun-wn-sc-badge"><b /></span>
        </div>
        <div className="kun-wn-sc-presets">
          <span className="kun-wn-sc-chip"><i /></span>
          <span className="kun-wn-sc-chip"><i data-short="true" /></span>
          <span className="kun-wn-sc-chip" data-active="true">
            <Moon size={8} strokeWidth={2.4} />
            <i />
          </span>
          <span className="kun-wn-sc-chip"><i data-short="true" /></span>
        </div>
        <div className="kun-wn-sc-queue">
          <span className="kun-wn-sc-dot" />
          <div className="kun-wn-sc-meta">
            <i />
            <em />
          </div>
          <span className="kun-wn-sc-send"><Send size={8} strokeWidth={2.3} /></span>
        </div>
      </div>
    </div>
  )
}

function RemoteCenterPreview(): ReactElement {
  return (
    <div className="kun-wn-preview kun-wn-preview--remote-center" aria-hidden="true">
      <div className="kun-wn-rc-stage">
        <div className="kun-wn-rc-desktop">
          <div className="kun-wn-rc-bar"><b /><b /><i /></div>
          <div className="kun-wn-rc-canvas">
            <div className="kun-wn-rc-mini">
              <span className="kun-wn-rc-mini-bar" />
              <i />
              <em />
            </div>
            <div className="kun-wn-rc-badges">
              <span data-tone="0"><FolderUp size={8} strokeWidth={2.3} /></span>
              <span data-tone="1"><Mic size={8} strokeWidth={2.3} /></span>
            </div>
          </div>
        </div>
        <div className="kun-wn-rc-bridge">
          <span className="kun-wn-rc-beam" />
          <b className="kun-wn-rc-wifi"><Wifi size={9} strokeWidth={2.4} /></b>
          <span className="kun-wn-rc-beam" />
        </div>
        <div className="kun-wn-rc-tablet">
          <span className="kun-wn-rc-cam" />
          <div className="kun-wn-rc-ext">
            <span className="kun-wn-rc-ext-head" />
            <div className="kun-wn-rc-ext-card"><i /><em /></div>
            <div className="kun-wn-rc-ext-bar"><b /><b data-tone="1" /></div>
          </div>
        </div>
      </div>
    </div>
  )
}

const FEATURES: ReadonlyArray<{
  id: WhatsNewDriveDestination
  tone: 'teal' | 'amber' | 'cobalt'
  title: string
  body: string
  action: string
  Preview: () => ReactElement
}> = [
  {
    id: 'kundive',
    tone: 'teal',
    title: 'whatsNewDriveKundiveTitle',
    body: 'whatsNewDriveKundiveBody',
    action: 'whatsNewDriveKundiveAction',
    Preview: KundivePreview
  },
  {
    id: 'scheduled-send',
    tone: 'amber',
    title: 'whatsNewDriveScheduleTitle',
    body: 'whatsNewDriveScheduleBody',
    action: 'whatsNewDriveScheduleAction',
    Preview: ScheduledSendPreview
  },
  {
    id: 'remote-center',
    tone: 'cobalt',
    title: 'whatsNewDriveRemoteTitle',
    body: 'whatsNewDriveRemoteBody',
    action: 'whatsNewDriveRemoteAction',
    Preview: RemoteCenterPreview
  }
]

/** Decorative product sketches for the 0.4.11 release dialog, with direct jump actions. */
export function WhatsNewDriveHighlights({
  onSelect
}: {
  onSelect: (destination: WhatsNewDriveDestination) => void
}): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="kun-wn-drive-highlights" data-whats-new-drive>
      <div className="kun-wn-workbench-label">
        <span>{t('whatsNewWorkbenchHighlights')}</span>
        <span>{t('whatsNewWorkbenchPreview')}</span>
      </div>
      <ul className="kun-wn-drive-features">
        {FEATURES.map(({ id, tone, title, body, action, Preview }) => (
          <li key={id} className="kun-wn-drive-card" data-tone={tone} data-whats-new-feature={id}>
            <Preview />
            <div className="kun-wn-drive-copy">
              <h3>{t(title)}</h3>
              <p>{t(body)}</p>
              {id === 'kundive' && !localKundivePlatform() ? (
                <small className="kun-wn-drive-platforms">{t('whatsNewDriveKundivePlatforms')}</small>
              ) : (
                <button
                  type="button"
                  className="kun-wn-drive-action"
                  data-whats-new-action={id}
                  onClick={() => onSelect(id)}
                >
                  <span>{t(action)}</span>
                  <ArrowRight size={13} strokeWidth={1.9} aria-hidden="true" />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
