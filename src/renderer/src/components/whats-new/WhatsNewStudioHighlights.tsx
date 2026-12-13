import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Camera, Check, Code2, RefreshCw, Sparkles } from 'lucide-react'
import './whats-new-studio-previews.css'

export type WhatsNewStudioDestination = 'kun-chat' | 'model-sources' | 'code-simulator'

function KunMemoryPreview(): ReactElement {
  return (
    <div className="kun-wn-preview kun-wn-preview--kun-memory" aria-hidden="true">
      <div className="kun-wn-km-card">
        <div className="kun-wn-km-bar">
          <span className="kun-wn-km-avatar"><b /><i /></span>
          <span className="kun-wn-km-source"><Code2 size={9} strokeWidth={2.2} /><em /></span>
        </div>
        <div className="kun-wn-km-body">
          <div className="kun-wn-km-review">
            <span className="kun-wn-km-check"><Check size={8} strokeWidth={3} /></span>
            <div className="kun-wn-km-lines"><i /><em /></div>
          </div>
          <div className="kun-wn-km-routines">
            <span data-active="true"><b /><i /></span>
            <span><b /><i /></span>
            <span><b /><i /></span>
          </div>
        </div>
      </div>
    </div>
  )
}

function ModelSourcesPreview(): ReactElement {
  return (
    <div className="kun-wn-preview kun-wn-preview--sources" aria-hidden="true">
      <div className="kun-wn-ms-popover">
        <div className="kun-wn-ms-head">
          <span className="kun-wn-ms-search"><i /></span>
          <span className="kun-wn-ms-ultra"><Sparkles size={8} strokeWidth={2.4} /><b /></span>
        </div>
        <div className="kun-wn-ms-rows">
          <div className="kun-wn-ms-row" data-active="true">
            <span className="kun-wn-ms-dot" data-tone="0" />
            <div className="kun-wn-ms-meta">
              <i />
              <span className="kun-wn-ms-meter" data-tone="0"><b /></span>
            </div>
            <span className="kun-wn-ms-refresh"><RefreshCw size={8} strokeWidth={2.2} /></span>
          </div>
          <div className="kun-wn-ms-row">
            <span className="kun-wn-ms-dot" data-tone="1" />
            <div className="kun-wn-ms-meta">
              <i data-short="true" />
              <span className="kun-wn-ms-meter" data-tone="1"><b /></span>
            </div>
            <span className="kun-wn-ms-pill" />
          </div>
        </div>
      </div>
    </div>
  )
}

function LocalSimulatorPreview(): ReactElement {
  return (
    <div className="kun-wn-preview kun-wn-preview--simulator" aria-hidden="true">
      <div className="kun-wn-sim-stage">
        <div className="kun-wn-sim-phone">
          <div className="kun-wn-sim-notch" />
          <div className="kun-wn-sim-screen">
            <span className="kun-wn-sim-header" />
            <div className="kun-wn-sim-box">
              <i />
              <em />
              <span className="kun-wn-sim-focus" />
            </div>
            <div className="kun-wn-sim-footer"><b /><b data-tone="1" /></div>
          </div>
        </div>
        <div className="kun-wn-sim-rail">
          <span className="kun-wn-sim-tool" data-tone="0"><Camera size={9} strokeWidth={2.2} /></span>
          <span className="kun-wn-sim-tool" data-tone="1"><Check size={9} strokeWidth={2.6} /></span>
          <div className="kun-wn-sim-diff"><i /><em /></div>
        </div>
      </div>
    </div>
  )
}

const FEATURES: ReadonlyArray<{
  id: WhatsNewStudioDestination
  title: string
  body: string
  action: string
  Preview: () => ReactElement
}> = [
  {
    id: 'kun-chat',
    title: 'whatsNewStudioKunTitle',
    body: 'whatsNewStudioKunBody',
    action: 'whatsNewStudioKunAction',
    Preview: KunMemoryPreview
  },
  {
    id: 'model-sources',
    title: 'whatsNewStudioSourcesTitle',
    body: 'whatsNewStudioSourcesBody',
    action: 'whatsNewStudioSourcesAction',
    Preview: ModelSourcesPreview
  },
  {
    id: 'code-simulator',
    title: 'whatsNewStudioSimulatorTitle',
    body: 'whatsNewStudioSimulatorBody',
    action: 'whatsNewStudioSimulatorAction',
    Preview: LocalSimulatorPreview
  }
]

/** Decorative product sketches for the 0.4.10 release dialog, with direct jump actions. */
export function WhatsNewStudioHighlights({
  onSelect
}: {
  onSelect: (destination: WhatsNewStudioDestination) => void
}): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="kun-wn-studio-highlights" data-whats-new-studio>
      <div className="kun-wn-workbench-label">
        <span>{t('whatsNewWorkbenchHighlights')}</span>
        <span>{t('whatsNewWorkbenchPreview')}</span>
      </div>
      <ul className="kun-wn-studio-features">
        {FEATURES.map(({ id, title, body, action, Preview }) => (
          <li key={id} className="kun-wn-studio-card" data-whats-new-feature={id}>
            <Preview />
            <div className="kun-wn-studio-copy">
              <h3>{t(title)}</h3>
              <p>{t(body)}</p>
              <button
                type="button"
                className="kun-wn-studio-action"
                data-whats-new-action={id}
                onClick={() => onSelect(id)}
              >
                <span>{t(action)}</span>
                <ArrowRight size={13} strokeWidth={1.9} aria-hidden="true" />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
