import { useEffect, type ReactElement } from 'react'
import { Settings2 } from 'lucide-react'
import type { TFunction } from 'i18next'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { AgentIcon } from '../agent-icon'
import { harnessRowAvailable } from '../../store/harness-store'
import { readyHarnessProfiles } from '@shared/harness-enablement'
import { ComposerAgentRailQuota, SUBSCRIPTION_QUOTA_AGENTS } from './ComposerAgentRailQuota'
import type { ComposerAgentModeControls, AgentModeSurface } from './FloatingComposerAgentModePicker'

export type ComposerAgentRailProps = {
  controls: ComposerAgentModeControls
  surface: AgentModeSurface
  disabled: boolean
}

/** The highlighted cell is the catalog being viewed, not a route change. */
export function ComposerAgentRail({
  controls, surface, disabled, browsedHarnessId, onBrowse, t
}: ComposerAgentRailProps & {
  browsedHarnessId: string
  onBrowse: (harnessId: string) => void
  t: TFunction<'common'>
}): ReactElement {
  const externalRows = controls.rows.filter((row) => row.definition.id !== 'kun' && harnessRowAvailable(row))
  useEffect(() => { controls.onOpen() }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  // A provider-routed active Agent has no subscription quota to show.
  const showQuota = (row: AdeHarnessRow): boolean => SUBSCRIPTION_QUOTA_AGENTS.includes(row.definition.id) &&
    readyHarnessProfiles(row).some((profile) => profile.credentialMode === 'native-login') &&
    (row.definition.id !== controls.harnessId || !controls.credentialMode || controls.credentialMode === 'native-login')

  const cell = (id: string, optionKey: string, label: string, quota = false): ReactElement => {
    const selected = id === browsedHarnessId
    return (
      <button key={id} type="button" role="menuitemradio" aria-checked={selected} aria-label={label} title={label}
        disabled={disabled} data-agent-mode-option={optionKey} data-harness-id={id} data-agent-rail-item
        onClick={() => onBrowse(id)} className={`ds-composer-agent-rail-item${selected ? ' is-selected' : ''}`}>
        <AgentIcon harnessId={id} size={18} />
        {quota ? <ComposerAgentRailQuota harnessId={id} t={t} /> : null}
      </button>
    )
  }

  return (
    <nav className="ds-composer-agent-rail" role="menu" aria-label={t('adeHarnessPicker.browseCatalogs')} data-composer-agent-rail>
      {cell('kun', surface === 'write' ? 'kun-write' : 'kun-code', 'Kun')}
      {externalRows.length > 0 || controls.loading ? <span className="ds-composer-agent-rail-divider" aria-hidden /> : null}
      {externalRows.map((row) => cell(row.definition.id, row.definition.id, row.definition.displayName, showQuota(row)))}
      <button type="button" data-agent-mode-manage aria-label={t('adeHarnessOpenSettings')} title={t('adeHarnessOpenSettings')}
        onClick={() => controls.onManage()} className="ds-composer-agent-rail-manage">
        <Settings2 className="h-3.5 w-3.5" aria-hidden />
      </button>
    </nav>
  )
}
