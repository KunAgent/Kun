import { useEffect, useState, type ReactElement } from 'react'
import { Loader2, Settings2 } from 'lucide-react'
import type { TFunction } from 'i18next'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import { AgentIcon } from '../agent-icon'
import { harnessConnectionPresentation } from '../../lib/harness-connection-presentation'
import { harnessRowAvailable } from '../../store/harness-store'
import { readyHarnessProfiles } from '@shared/harness-enablement'
import { ComposerAgentRailQuota, SUBSCRIPTION_QUOTA_AGENTS } from './ComposerAgentRailQuota'
import type { ComposerAgentModeControls, AgentModeSurface } from './FloatingComposerAgentModePicker'
import type { ModelEngineAccount } from './composer-model-engines'

export type ComposerAgentRailProps = {
  controls: ComposerAgentModeControls
  surface: AgentModeSurface
  disabled: boolean
  /** Pins the model once a same-model engine switch has taken effect (the switch resets it to the Agent's default). */
  applyModel?: (harnessId: string, model: string, account?: ModelEngineAccount) => void
}

type Selection = { harnessId: string; label: string }

/**
 * Left icon rail of the unified model panel: Kun and every ready external
 * Agent get one cell. Picking one switches the execution Agent while the panel
 * stays open, so the model list next to it can be chosen straight away.
 */
export function ComposerAgentRail({
  controls, surface, disabled, t
}: ComposerAgentRailProps & { t: TFunction<'common'> }): ReactElement {
  const [pending, setPending] = useState<Selection | null>(null)
  const scopeRoots = controls.workspaceRoots ?? []
  const supportsAdditionalRoots = controls.supportsAdditionalRoots ?? ((): boolean => false)
  const externalRows = controls.rows.filter((row) => row.definition.id !== 'kun' && harnessRowAvailable(row))
  const kunRow = controls.rows.find((row) => row.definition.id === 'kun')
  const kunUnavailable = kunRow ? harnessConnectionPresentation(kunRow).code : null
  const writeSurface = surface === 'write'
  // Design is a capability the Code agent opens itself, so every pick lands on Code (or Work).
  const targetSurface: AgentModeSurface = writeSurface ? 'write' : 'code'

  // Opening the panel refreshes the Agent rows once, like the old standalone picker did.
  useEffect(() => { controls.onOpen() }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  const available = (harnessId: string): boolean => {
    const row = controls.rows.find((entry) => entry.definition.id === harnessId)
    return row ? harnessConnectionPresentation(row).code === null : harnessId === 'kun'
  }
  const blocked = (harnessId: string): boolean => scopeRoots.length > 1 && !supportsAdditionalRoots(harnessId)
  const select = (selection: Selection): void => {
    if (disabled || !available(selection.harnessId)) return
    // Moving a started thread is not gated: the pick only applies to the next
    // message and the composer offers an undo. Only an unhostable scope stops it.
    if (selection.harnessId !== controls.harnessId && blocked(selection.harnessId)) {
      setPending(selection)
      return
    }
    controls.onSelect(selection.harnessId, targetSurface)
  }

  // Only a native sign-in has a subscription to read; a provider-routed active Agent has none.
  const showQuota = (row: AdeHarnessRow | undefined): boolean => Boolean(row) &&
    SUBSCRIPTION_QUOTA_AGENTS.includes(row!.definition.id) &&
    readyHarnessProfiles(row!).some((profile) => profile.credentialMode === 'native-login') &&
    (row!.definition.id !== controls.harnessId || !controls.credentialMode || controls.credentialMode === 'native-login')

  const cell = (opts: {
    id: string; optionKey: string; label: string; detail?: string; icon: ReactElement
    unavailable?: boolean; busy?: boolean; quota?: boolean; onClick: () => void
  }): ReactElement => {
    const selected = opts.id === controls.harnessId
    return (
      <button
        key={opts.id}
        type="button"
        role="menuitemradio"
        aria-checked={selected}
        aria-label={opts.label}
        title={opts.detail ? `${opts.label} · ${opts.detail}` : opts.label}
        disabled={disabled}
        data-agent-mode-option={opts.optionKey}
        data-harness-id={opts.id}
        data-agent-rail-item
        onClick={opts.onClick}
        className={`ds-composer-agent-rail-item${selected ? ' is-selected' : ''}${opts.unavailable ? ' is-unavailable' : ''}`}
      >
        {opts.icon}
        {opts.busy ? <Loader2 className="ds-composer-agent-rail-busy h-3 w-3 animate-spin" aria-hidden /> : null}
        {opts.quota ? <ComposerAgentRailQuota harnessId={opts.id} t={t} /> : null}
      </button>
    )
  }

  return (
    <>
      <nav className="ds-composer-agent-rail" aria-label={t('composerAgentMode.title')} data-composer-agent-rail>
        {cell({
          id: 'kun', optionKey: writeSurface ? 'kun-write' : 'kun-code', label: 'Kun',
          unavailable: Boolean(kunUnavailable), icon: <AgentIcon harnessId="kun" size={18} />,
          onClick: () => select({ harnessId: 'kun', label: 'Kun' })
        })}
        {externalRows.length > 0 || controls.loading ? <span className="ds-composer-agent-rail-divider" aria-hidden /> : null}
        {externalRows.map((row) => {
          const id = row.definition.id
          const { code, labelKey, nextStepKey } = harnessConnectionPresentation(row)
          const reason = [labelKey ? t(labelKey) : '', nextStepKey ? t(nextStepKey) : ''].filter(Boolean).join(' · ')
          const needsRepair = Boolean(code && code !== 'detecting')
          return cell({
            id, optionKey: id, label: row.definition.displayName, detail: reason || undefined,
            unavailable: needsRepair, busy: code === 'detecting', quota: !needsRepair && showQuota(row), icon: <AgentIcon harnessId={id} size={18} />,
            onClick: () => (needsRepair ? controls.onManage(id) : select({ harnessId: id, label: row.definition.displayName }))
          })
        })}
        <button
          type="button"
          data-agent-mode-manage
          aria-label={t('adeHarnessOpenSettings')}
          title={t('adeHarnessOpenSettings')}
          onClick={() => controls.onManage()}
          className="ds-composer-agent-rail-manage"
        >
          <Settings2 className="h-3.5 w-3.5" aria-hidden />
        </button>
      </nav>
      {pending ? (
        <div className="ds-composer-agent-confirm" data-agent-workspace-blocked-notice role="alertdialog">
          <p className="break-words text-[13px] font-medium text-ds-ink">{pending.label}</p>
          <p role="status" data-agent-workspace-blocked className="mt-1 text-[12px] leading-5 text-ds-muted">
            {t('adeHarnessPicker.workspaceUnsupported', { name: pending.label })}
          </p>
          <div className="mt-2.5 border-t border-ds-border-muted pt-2.5" data-agent-workspace-scope>
            <p className="text-[12px] leading-5 text-ds-muted">{t('adeHarnessPicker.workspaceScope', { total: scopeRoots.length })}</p>
            <ul className="mt-1 space-y-0.5">
              {scopeRoots.map((root) => <li key={root} title={root} className="truncate text-[11px] leading-4 text-ds-faint">{root}</li>)}
            </ul>
          </div>
          <div className="mt-3 flex justify-end">
            <button type="button" data-agent-mode-confirm-cancel onClick={() => setPending(null)}
              className="rounded-lg px-2.5 py-1 text-[12px] text-ds-muted hover:bg-ds-hover">{t('cancel')}</button>
          </div>
        </div>
      ) : null}
    </>
  )
}
