import { useTranslation } from 'react-i18next'
import { useChatStore } from '../../store/chat-store'
import { openHarnessAccountSettings } from '../../lib/harness-account-settings'
import type { ManagedHarnessAccountId } from '../../../../../kun/src/contracts/harness-accounts'

/**
 * Actions for terminal turn runtime errors. The Continue prompt differs by
 * error code: output truncation asks the model to resume with smaller pieces,
 * while restart interrupts ask it to verify state and finish the original task.
 */
export function useTurnRuntimeErrorActions(): {
  continueInterruptedTask: (code?: string) => void
  openProviderSettings: () => void
  openAgentSettings: (owner?: ManagedHarnessAccountId) => void
} {
  const { t } = useTranslation('common')
  const sendMessage = useChatStore((s) => s.sendMessage)
  const openSettings = useChatStore((s) => s.openSettings)
  return {
    continueInterruptedTask: (code) => {
      const prompt = t(
        code === 'output_truncated'
          ? 'continueTruncatedTaskPrompt'
          : 'continueInterruptedTaskPrompt'
      )
      void (async () => {
        const current = useChatStore.getState()
        const hasPaused = current.queuedMessages.some(
          (row) => row.deliveryState === 'paused' && !row.editIntent && !row.waitForRuntimeAdmission
        )
        if (hasPaused) {
          const alreadyQueued = current.queuedMessages.some(
            (row) => row.text.trim() === prompt.trim()
          )
          if (!alreadyQueued) {
            await sendMessage(prompt)
          }
          await useChatStore.getState().resumePausedQueuedMessages()
          return
        }
        await sendMessage(prompt)
      })()
    },
    openProviderSettings: () => openSettings('providers'),
    openAgentSettings: (owner) => owner ? openHarnessAccountSettings(owner, openSettings) : openSettings('agentsHarnesses')
  }
}
