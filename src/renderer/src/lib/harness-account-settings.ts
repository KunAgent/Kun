import { managedAccountForRoute, type ManagedHarnessAccountId } from '../../../../kun/src/contracts/harness-accounts'
import { useChatStore } from '../store/chat-store'
import { useHarnessStore } from '../store/harness-store'
import { harnessDisplayName } from './harness-display-name'

export function openHarnessAccountSettings(id: ManagedHarnessAccountId, openSettings = useChatStore.getState().openSettings): void {
  useHarnessStore.setState({ settingsHarnessId: id, settingsHarnessTab: 'connection' })
  openSettings('agentsHarnesses')
}

export function harnessAccountSettingsAction(id: string | undefined, mode: string | undefined,
  t: (key: string, options: { agent: string }) => string, openSettings?: ReturnType<typeof useChatStore.getState>['openSettings']) {
  const owner = managedAccountForRoute(id, mode)
  if (!owner) return undefined
  return {
    label: t('planBuildAgentSetupAction', { agent: harnessDisplayName(owner, []) }),
    open: () => openHarnessAccountSettings(owner, openSettings)
  }
}
