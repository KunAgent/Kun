import { useEffect, type ReactElement } from 'react'
import { KubaiSliders as Settings2 } from '../icons/kubai-main-icons'
import type { TFunction } from 'i18next'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { AgentIcon } from '../agent-icon'
import { ComposerLocalAgents } from './ComposerLocalAgents'
import { harnessRowAvailable } from '../../store/harness-store'
import { readyHarnessProfiles } from '@shared/harness-enablement'
import { ComposerAgentRailQuota, SUBSCRIPTION_QUOTA_AGENTS } from './ComposerAgentRailQuota'
import { singleReadyProviderAccountId } from './composer-subscription-selection'
import type { ComposerAgentModeControls, AgentModeSurface } from './FloatingComposerAgentModePicker'

export type ComposerAgentRailProps = {
  controls: ComposerAgentModeControls
  surface: AgentModeSurface
  disabled: boolean
}

/** The highlighted cell is the catalog being viewed, not a route change. */
export function ComposerAgentRail({
  controls, surface, disabled, browsedHarnessId, onBrowse, onClose, t
}: ComposerAgentRailProps & {
  browsedHarnessId: string
  onBrowse: (harnessId: string) => void
  onClose: () => void
  t: TFunction<'common'>
}): ReactElement {
  const externalRows = controls.rows.filter((row) => row.definition.id !== 'kun' && harnessRowAvailable(row))
  useEffect(() => { controls.onOpen() }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  // A provider-routed active Agent has no native subscription quota to show,
  // except Cursor whose subscription accounts use the `provider` mode directly.
  const quotaTarget = (row: AdeHarnessRow): { credentialMode: 'native-login' | 'provider'; providerId?: string } | null => {
    const id = row.definition.id
    if (!SUBSCRIPTION_QUOTA_AGENTS.includes(id)) return null
    if (id === 'cursor') {
      if (id === controls.harnessId && controls.credentialMode && controls.credentialMode !== 'provider') return null
      const activeProviderId = id === controls.harnessId ? controls.providerId?.trim() : ''
      const providerId = (activeProviderId && activeProviderId !== 'default' ? activeProviderId : undefined)
        ?? singleReadyProviderAccountId(row)
      return providerId ? { credentialMode: 'provider', providerId } : null
    }
    const nativeReady = readyHarnessProfiles(row).some((profile) => profile.credentialMode === 'native-login') &&
      (id !== controls.harnessId || !controls.credentialMode || controls.credentialMode === 'native-login')
    return nativeReady ? { credentialMode: 'native-login' } : null
  }

  const cell = (
    id: string,
    optionKey: string,
    label: string,
    quota: { credentialMode: 'native-login' | 'provider'; providerId?: string } | null = null
  ): ReactElement => {
    const selected = id === browsedHarnessId
    return (
      <button key={id} type="button" role="menuitemradio" aria-checked={selected} aria-label={label} title={label}
        disabled={disabled} data-agent-mode-option={optionKey} data-harness-id={id} data-agent-rail-item
        onClick={() => onBrowse(id)} className={`ds-composer-agent-rail-item${selected ? ' is-selected' : ''}`}>
        <AgentIcon harnessId={id} size={18} />
        {quota ? (
          <ComposerAgentRailQuota
            harnessId={id} credentialMode={quota.credentialMode} providerId={quota.providerId}
            activeSelection={controls.quotaSelection}
            workspaceRoot={controls.quotaSelection?.workspaceRoot ?? controls.workspaceRoots?.[0]}
            t={t}
          />
        ) : null}
      </button>
    )
  }

  return (
    <nav className="ds-composer-agent-rail" role="menu" aria-label={t('adeHarnessPicker.browseCatalogs')} data-composer-agent-rail>
      {cell('kun', surface === 'write' ? 'kun-write' : 'kun-code', 'Kun')}
      {externalRows.length > 0 || controls.loading ? <span className="ds-composer-agent-rail-divider" aria-hidden /> : null}
      {externalRows.map((row) => cell(row.definition.id, row.definition.id, row.definition.displayName, quotaTarget(row)))}
      {controls.discoverLocalAgents && !disabled ? <ComposerLocalAgents key={controls.contextKey} rail controls={controls}
        onReady={(row) => onBrowse(row.definition.id)} onClose={onClose} /> : null}
      <button type="button" data-agent-mode-manage aria-label={t('adeHarnessOpenSettings')} title={t('adeHarnessOpenSettings')}
        onClick={() => controls.onManage()} className="ds-composer-agent-rail-manage">
        <Settings2 className="h-3.5 w-3.5" aria-hidden />
      </button>
    </nav>
  )
}
