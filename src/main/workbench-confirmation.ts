import { nativeTheme, type BrowserWindow } from 'electron'
import type { AppSettingsV1 } from '../shared/app-settings'
import type { ProtectedRoomDialogContent } from './protected-room-dialog-html'
import { showProtectedRoomDialog } from './protected-room-dialog'

export function dialogDefaults(locale: string, dark: boolean) {
  const zh = locale.toLowerCase().startsWith('zh')
  return {
    variant: 'confirmation' as const,
    language: zh ? 'zh' as const : 'en' as const,
    dark,
    subtitle: '',
    body: '',
    workspaceLabel: zh ? '工作区' : 'Workspace',
    footnote: '',
    cancelLabel: zh ? '取消' : 'Cancel'
  }
}

export function settingsDialogDefaults({ locale, theme }: Pick<AppSettingsV1, 'locale' | 'theme'>) {
  return dialogDefaults(locale, theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors))
}

/** Call inside the owner's existing dialog queue. Never accept a decision for a replaced workbench. */
export async function confirmWorkbenchAction(
  parent: BrowserWindow,
  content: ProtectedRoomDialogContent,
  current: () => boolean
): Promise<boolean> {
  if (!current()) return false
  const accepted = await showProtectedRoomDialog(parent, content, async () => current())
  return accepted === true && current()
}
