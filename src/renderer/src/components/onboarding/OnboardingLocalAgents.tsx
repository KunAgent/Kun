import { useEffect, useState, type ReactElement } from 'react'
import { ArrowRight, RotateCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import type { KunHarnessSettingsV1 } from '@shared/app-settings'
import { useHarnessStore } from '../../store/harness-store'
import { rescanLocalAgents, watchLocalAgentCatalog } from '../../store/local-agent-discovery'
import { setupLoginCommand } from '../ade/agent-center-actions'
import { systemLogin } from '../ade/local-agent-connection'
import { AgentIcon } from '../agent-icon'
import { onboardingAgentLists, onboardingAgentStatus } from './onboarding-agents'
import { OnboardingLoginCommand } from './OnboardingLoginCommand'

/** Discovery is read-only. Choosing an Agent just opens the permission step. */
export function OnboardingLocalAgents({ settings, disabled, onChoose }: {
  settings: KunHarnessSettingsV1
  disabled: boolean
  onChoose: (row: AdeHarnessRow) => void
}): ReactElement {
  const { t } = useTranslation('settings')
  const rows = useHarnessStore((state) => state.rows)
  const loading = useHarnessStore((state) => state.rowsLoading ||
    (!state.rows.length && state.rowsLoadedAt === undefined && !state.rowsError))
  const failed = useHarnessStore((state) => Boolean(state.rowsError))
  const [refreshing, setRefreshing] = useState(false)
  useEffect(watchLocalAgentCatalog, [])
  const candidates = rows.filter((row) => systemLogin(row, settings))
  const installed = onboardingAgentLists(candidates, settings).installed
    .filter((row) => row.status.installed === 'yes')
    .map((row) => {
      const status = onboardingAgentStatus(row, settings)
      return { row, status, selectable: status === 'connected' || status === 'ready' }
    })
  const scanning = refreshing || loading || candidates.some((row) => row.status.detecting)
  const message = failed && !refreshing ? 'onboarding.local.failed'
    : installed.some((item) => item.selectable) ? 'onboarding.local.hint'
    : scanning ? 'onboarding.agents.scanning'
    : installed.length ? 'onboarding.local.needsAction' : 'onboarding.local.empty'
  const rescan = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await rescanLocalAgents(candidates, settings.disabledIds)
    } catch {
      // The catalog publishes list failures as rowsError for retry.
    } finally {
      setRefreshing(false)
    }
  }
  return (
    <section className="kun-onb-local" aria-labelledby="kun-onb-local-title" data-onboarding-local>
      <div className="kun-onb-section-label">
        <span id="kun-onb-local-title">{t('onboarding.local.title')}</span>
        <button type="button" className="kun-onb-btn" disabled={disabled || refreshing || loading}
          data-onboarding-local-rescan onClick={() => { void rescan() }}>
          <RotateCw size={13} aria-hidden="true" />{t('onboarding.agents.rescan')}
        </button>
      </div>
      <p role="status">{t(message)}</p>
      {!failed && installed.length > 0 ? (
        <div className="kun-onb-local-choices">
          {installed.map(({ row, status, selectable }) => {
            const { id, displayName, setup } = row.definition
            const login = status === 'login' ? setupLoginCommand(setup, row.status.resolvedCommand, window.kunGui.platform) : null
            const label = t('onboarding.local.choose', { name: displayName })
            return selectable ? (
              <button type="button" key={id} className="kun-onb-btn is-accent" data-onboarding-local-choice={id}
                disabled={disabled || refreshing} onClick={() => onChoose(row)}>
                <AgentIcon harnessId={id} size={17} />{label}<ArrowRight size={14} aria-hidden="true" />
              </button>
            ) : (
              <div key={id} className="kun-onb-local-help" data-onboarding-local-status={status}>
                <span>
                  <AgentIcon harnessId={id} size={16} />{displayName} · {t(`onboarding.agents.status.${status}`)}
                  {login ? <OnboardingLoginCommand key={login.command} name={displayName} command={login.command}
                    disabled={disabled || refreshing} /> : null}
                </span>
                {status === 'outdated' ? <span>{t('onboarding.local.upgrade')}</span> : null}
                {status === 'login' ? <span>{t(login?.note?.includes('/login')
                  ? 'onboarding.local.loginInSession' : 'onboarding.local.login')}</span> : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}
