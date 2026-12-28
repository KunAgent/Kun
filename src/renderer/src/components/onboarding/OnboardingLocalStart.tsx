import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import type { AdeHarnessRow } from '@shared/ade-harnesses'
import type { AppSettingsV1, KunToolPermissionMode } from '@shared/app-settings'
import { harnessProfileEnabled, harnessProfileReady } from '@shared/harness-enablement'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { runTrustedUserActivation } from '../../extensions/protected-user-activation'
import { emitRendererSettingsChanged } from '../../lib/keyboard-shortcut-settings'
import { useChatStore } from '../../store/chat-store'
import { useHarnessStore } from '../../store/harness-store'
import { saveConnection, systemLogin } from '../ade/local-agent-connection'
import { useAgentEnablement } from '../ade/use-agent-enablement'
import { finishInitialSetup } from '../initial-setup-dialog-support'
import { initialSetupPermissionMode, initialSetupPermissionPatch } from '../initial-setup-permission'
import { OnboardingPermissionStep } from './OnboardingPermissionStep'
import { OnboardingShell, type OnboardingShellProps } from './OnboardingShell'
import { onboardingHarnessSettings } from './use-onboarding-harness-settings'

/** Keep the native-login path separate from the model/credential draft. */
export function OnboardingLocalStart({ row, form, stored, stepDetails, onBack, onSkip, dismissing }: {
  row: AdeHarnessRow
  form: AppSettingsV1
  stored: AppSettingsV1
  stepDetails: OnboardingShellProps['stepDetails']
  onBack: () => void
  onSkip: () => void
  dismissing: boolean
}): ReactElement {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation('common')
  const { id, displayName } = row.definition
  const [settings, setSettings] = useState(() => onboardingHarnessSettings(stored))
  const [mode, setMode] = useState(() => initialSetupPermissionMode(stored))
  const [touched, setTouched] = useState(false)
  const [declined, setDeclined] = useState<KunToolPermissionMode | null>(null)
  const [error, setError] = useState('')
  const [finishing, setFinishing] = useState(false)
  const gate = useAgentEnablement({ row, settings,
    patch: (_patch, signal) => saveConnection(row, settings, signal),
    onCommitted: () => { void finish() }
  })
  const busy = gate.checking || finishing || dismissing

  // Only commit the default after the checked profile is actually available in
  // the runtime catalog. Never persist the provider draft or its credentials.
  const finish = async (): Promise<void> => {
    setFinishing(true)
    try {
      const { probeRuntime, reloadUiSettings, openCode, closeInitialSetup } = useChatStore.getState()
      // Reloading UI settings before the final write would undo the user's
      // chosen language and theme, which are still only a preview here.
      await probeRuntime('user')
      const state = useChatStore.getState()
      if (state.runtimeConnection !== 'ready') {
        setError(state.error?.trim() || tc('runtimeFetchFailed'))
        return
      }
      let latest = await rendererRuntimeClient.getSettings({ forceRefresh: true })
      const patch = touched ? initialSetupPermissionPatch(latest, { permissionMode: mode, permissionTouched: true }) : null
      if (patch) {
        latest = await rendererRuntimeClient.setSettings(patch)
        emitRendererSettingsChanged(latest)
        if (initialSetupPermissionMode(latest) !== mode) {
          setDeclined(mode)
          setMode(initialSetupPermissionMode(latest))
          setTouched(false)
          return
        }
      }
      const harnesses = onboardingHarnessSettings(latest)
      setSettings(harnesses)
      const catalog = useHarnessStore.getState()
      const current = catalog.rows.find((entry) => entry.definition.id === id)
      if (catalog.rowsError || !current || !systemLogin(current, harnesses) ||
        !harnessProfileEnabled(harnesses, gate.profile) || !harnessProfileReady(current, gate.profile) ||
        (harnesses.defaultHarnessId !== id && harnesses.defaultHarnessId !== onboardingHarnessSettings(stored).defaultHarnessId)) {
        setError(tc('composerLocalAgents.notReady'))
        return
      }
      const saved = await rendererRuntimeClient.setSettings({ initialSetupCompleted: true, locale: form.locale,
        theme: form.theme, agents: { kun: { harnesses: { defaultHarnessId: id } } } })
      if (!saved.initialSetupCompleted || onboardingHarnessSettings(saved).defaultHarnessId !== id) {
        setError(tc('agentEnablement.saveFailed'))
        return
      }
      emitRendererSettingsChanged(saved)
      await reloadUiSettings()
      await finishInitialSetup({ mode: 'required', closeInitialSetup, openCode: async () => {
        await openCode()
        // With no project yet there is no project-defaults query to seed the composer.
        // Never change an existing conversation or override a project's own route.
        const state = useChatStore.getState()
        if (!state.activeThreadId && !state.workspaceRoot.trim()) {
          state.setDraftComposerSource({ harnessId: id, credentialMode: 'native-login', modelId: '', providerId: '' })
        }
      } })
    } catch {
      setError(tc('agentEnablement.saveFailed'))
    } finally {
      setFinishing(false)
    }
  }
  const failure = error || (gate.error ? tc(gate.error) : '')
  return (
    <OnboardingShell step="permission" localStart direction="forward" contentKey={id} saved={false} preview={false}
      leaving={false} stepDetails={{ ...stepDetails, welcome: displayName }} bubble={t('onboarding.permission.tip', { mode: t('toolPermissionAskForApproval') })}
      title={t('onboarding.permission.title')} subtitle={t('onboarding.local.confirm', { name: displayName })}
      skipLabel={t('onboarding.skip')} skipDisabled={busy} onSkip={onSkip} onStepSelect={onBack}
      footer={<>
        <button type="button" className="kun-onb-ghost" data-onboarding-back disabled={busy} onClick={onBack}>
          <ArrowLeft size={16} aria-hidden />{t('onboarding.back')}
        </button>
        <div className="kun-onb-foot-end">
          {gate.checking && gate.phase !== 'activating' ? (
            <button type="button" className="kun-onb-ghost" onClick={gate.cancel}>{tc('agentEnablement.cancel')}</button>
          ) : null}
          <button type="button" className="kun-onb-primary" data-onboarding-primary disabled={busy}
            onClick={() => { setError(''); void gate.enable() }}>
            {busy ? <span className="kun-onb-spin" /> : null}
            {finishing || dismissing ? t('firstRunSaving') : gate.checking ? tc(`agentEnablement.phases.${gate.phase}`)
              : failure ? tc('composerLocalAgents.retry') : t('onboarding.local.start')}
            {!busy ? <ArrowRight size={16} aria-hidden /> : null}
          </button>
        </div>
      </>}>
      <OnboardingPermissionStep mode={mode} defaultMode={initialSetupPermissionMode(stored)} disabled={busy}
        declined={declined} onSelect={(event, choice) => runTrustedUserActivation(event, () => {
          setMode(choice); setTouched(true); setDeclined(null)
        })} />
      {failure ? <div className="kun-onb-callout" data-tone="danger" role="alert">{failure}</div> : null}
    </OnboardingShell>
  )
}
