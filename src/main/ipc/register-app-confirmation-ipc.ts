import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { ConfirmDialogOptions } from '../../shared/kun-gui-api-contracts'
import type { RegisterAppIpcHandlersOptions } from './app-ipc-handler-options'
import type { NativeDialogCoordinator } from '../native-dialog-coordinator'
import { chooseUnsavedDialog } from '../protected-room-dialog'
import { confirmWorkbenchAction, settingsDialogDefaults } from '../workbench-confirmation'
import { alertDialogPayloadSchema, confirmDialogPayloadSchema, unsavedPathsSchema } from './app-ipc-schemas'
import { assertTrustedWorkbenchSender, parseIpcPayload, revealDialogParent, trustedWorkbenchSenderIsCurrent } from './app-ipc-handler-utils'

/** General business prompts share Kun's visual surface, without granting tool consent. */
export function registerAppConfirmationIpcHandlers(
  options: RegisterAppIpcHandlersOptions,
  coordinator: NativeDialogCoordinator
): void {
  async function show(event: IpcMainInvokeEvent, request: (ConfirmDialogOptions & { workspaceMissing?: boolean }) | { paths: string[] }, notice = false) {
    const parent = options.getMainWindow()
    if (!parent || parent.isDestroyed()) return false
    const current = () => options.getMainWindow() === parent && !parent.isDestroyed() &&
      trustedWorkbenchSenderIsCurrent(event, parent)
    return coordinator.run(parent.webContents, async () => {
      const defaults = settingsDialogDefaults(await options.store.load())
      const zh = defaults.language === 'zh'
      if (!current()) return false
      revealDialogParent(parent)
      if ('paths' in request) {
        const { paths } = request
        const many = paths.length > 1
        const choice = await chooseUnsavedDialog(parent, {
          ...defaults, width: 520, section: zh ? '办公空间' : 'Work', kind: 'file', files: paths,
          title: many ? zh ? `离开前要保存 ${paths.length} 个文档吗？` : `Save ${paths.length} documents before leaving?`
            : zh ? '关闭前要保存修改吗？' : 'Save changes before closing?',
          footnote: zh ? '选择「放弃修改」会丢失上次保存后的所有编辑内容。' : 'Discarding loses all edits since the last save.',
          cancelLabel: zh ? '继续编辑' : 'Keep editing', discardLabel: zh ? '放弃修改' : 'Discard',
          confirmLabel: many ? zh ? '全部保存' : 'Save all' : zh ? '保存并关闭' : 'Save and close'
        }, async () => current())
        return current() ? choice : 'cancel'
      }
      if (notice && request.workspaceMissing) {
        return confirmWorkbenchAction(parent, {
          ...defaults, variant: 'notice', section: defaults.workspaceLabel, width: 460, kind: 'file',
          title: zh ? '工作目录暂时不可用' : 'Working directory unavailable',
          subtitle: zh ? '请重新连接存储设备，或选择其他工作目录后再创建会话。'
            : 'Reconnect the storage device or select another working directory before starting a conversation.',
          body: request.detail ?? '', confirmLabel: zh ? '知道了' : 'OK'
        }, current)
      }
      const style = request.presentation
      const conflict = style === 'overwrite' || style === 'backup-failed'
      const file = conflict || style === 'discard' || style === 'file'
      return confirmWorkbenchAction(parent, {
        ...defaults, variant: notice ? 'notice' : 'confirmation',
        kind: file ? 'file' : style === 'delete' ? 'delete' : style === 'revoke' ? 'key' : 'message',
        section: conflict ? zh ? '文件冲突' : 'File conflict' : file ? zh ? '办公空间' : 'Work'
          : style === 'revoke' ? zh ? '网关设置' : 'Gateway settings' : undefined,
        width: file || (request.detail?.length ?? 0) > 240 ? 520 : 460,
        danger: !!style && style !== 'file', prose: !file,
        title: request.message, body: file ? '' : request.detail ?? '',
        files: file && request.detail ? [request.detail] : undefined,
        comparison: style === 'overwrite' ? request.comparison : undefined,
        footnote: style === 'overwrite' ? zh ? 'Kun 会先尝试备份磁盘版本。如果备份失败，会再次询问你。'
          : 'Kun will try to back up the disk version and ask again if the backup fails.'
          : style === 'backup-failed' ? zh ? '被替换的内容将无法从本地历史中恢复。' : 'Replaced content cannot be restored from local history.' : '',
        bodyLabel: zh ? '详细说明' : 'Details',
        cancelLabel: request.cancelLabel ?? defaults.cancelLabel,
        confirmLabel: request.confirmLabel ?? (zh ? notice ? '知道了' : '确认' : 'OK')
      }, current)
    })
  }
  ipcMain.handle('dialog:unsaved', async (event, raw: unknown) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    const paths = parseIpcPayload('dialog:unsaved', unsavedPathsSchema, raw)
    const result = await show(event, { paths })
    return result === 'save' || result === 'discard' ? result : 'cancel'
  })
  ipcMain.handle('dialog:confirm', async (event, raw: unknown) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    return await show(event, parseIpcPayload('dialog:confirm', confirmDialogPayloadSchema, raw)) === true
  })
  ipcMain.handle('dialog:alert', async (event, raw: unknown): Promise<void> => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    const request = parseIpcPayload('dialog:alert', alertDialogPayloadSchema, raw)
    await show(event, { ...request, confirmLabel: request.buttonLabel }, true)
  })
}
