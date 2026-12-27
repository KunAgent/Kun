import { useEffect } from 'react'
import { useChatStore } from '../store/chat-store'

/**
 * Main shows allowance reminders (provider-quota-reminder-service), so they
 * also arrive while this window is closed. Clicking one opens the provider
 * settings here.
 */
export function useQuotaReminderNotifications(enabled: boolean): void {
  useEffect(() => {
    const api = typeof window === 'undefined' ? undefined : window.kunGui
    if (!enabled || typeof api?.onQuotaReminderClicked !== 'function') return
    return api.onQuotaReminderClicked(() => useChatStore.getState().openSettings('providers'))
  }, [enabled])
  useEffect(() => {
    const api = typeof window === 'undefined' ? undefined : window.kunGui?.storageCleanup
    if (!enabled || typeof api?.onWorkspaceProbe !== 'function') return
    return api.onWorkspaceProbe(async () => {
      const [{ workspaceProtection }, { useWriteWorkspaceStore }] = await Promise.all([
        import('../lib/workspace-cleanup-protection'), import('../write/write-workspace-store')
      ])
      return workspaceProtection(useChatStore.getState(), useWriteWorkspaceStore.getState())
    })
  }, [enabled])
  // Low-space alerts and advance notices both open the storage page.
  useEffect(() => {
    const api = typeof window === 'undefined' ? undefined : window.kunGui
    if (!enabled || typeof api?.storageCleanup?.onNoticeClicked !== 'function') return
    return api.storageCleanup.onNoticeClicked(() => useChatStore.getState().openSettings('storageCleanup'))
  }, [enabled])
}
