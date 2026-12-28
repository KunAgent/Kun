import type { ConfirmDialogOptions } from '../../../shared/kun-gui-api-contracts'
import i18n from 'i18next'
import { withNativeDialog } from './native-dialog-activity'

/**
 * Desktop confirmations use Kun's asynchronous Main-owned surface. A failed
 * prompt is cancellation, not a reason to open a second system dialog.
 * Keep the browser fallback only for clients without the desktop bridge.
 */
export async function confirmDialog(message: string, detail?: string, confirmLabel?: string,
  style: Pick<ConfirmDialogOptions, 'presentation' | 'comparison' | 'cancelLabel'> = {}
): Promise<boolean> {
  if (typeof window === 'undefined') return false
  if (typeof window.kunGui?.confirmDialog === 'function') {
    try {
      return await withNativeDialog(() => window.kunGui.confirmDialog({
        message,
        detail,
        confirmLabel: confirmLabel ?? (i18n.isInitialized ? i18n.t('common:confirm') : undefined),
        cancelLabel: i18n.isInitialized ? i18n.t('common:cancel') : undefined,
        ...style
      })) === true
    } catch {
      return false
    }
  }
  return typeof window.confirm === 'function' && window.confirm(detail ? `${message}\n\n${detail}` : message) === true
}

/** A missing/failed desktop decision must not silently discard a draft. */
export async function chooseUnsaved(paths: string[], leaving = false): Promise<'save' | 'discard' | 'cancel'> {
  if (typeof window === 'undefined') return 'cancel'
  const choose = window.kunGui?.chooseUnsaved
  if (choose) {
    try {
      const result = await withNativeDialog(() => choose(paths))
      return result === 'save' || result === 'discard' ? result : 'cancel'
    } catch {
      return 'cancel'
    }
  }
  // Older bridges and web clients have only binary prompts.
  const detail = paths.join('\n')
  if (await confirmDialog(i18n.t(leaving ? 'common:writeSaveAllUnsavedConfirm' : 'common:writeSaveUnsavedTabConfirm'), detail, i18n.t('common:save'))) return 'save'
  return await confirmDialog(i18n.t(leaving ? 'common:writeDiscardUnsavedChangesConfirm' : 'common:writeCloseUnsavedTabConfirm'), detail, i18n.t('common:changesDiscard')) ? 'discard' : 'cancel'
}
