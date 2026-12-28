import { ipcMain, nativeTheme, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { protectedApprovalControls } from './protected-approval-controls'
import { DailyPolicyRequest, dailyConsentSubject, type DailyView } from '../../../kun/src/contracts/kun-daily'
import { RoomPermissionRequestSchema, roomPermissionConsentSubject } from '../../../kun/src/contracts/room-permissions'
import type { RoomPermissionState } from '../../shared/rooms-api'
import type { KunProtectedApprovalRequest, KunProtectedApprovalResult } from '../../shared/kun-gui-api-protected-approval'
import { roomApprovalCopy } from '../../shared/room-approval-presentation'
import { createApprovalConsentToken, KUN_APPROVAL_CONSENT_HEADER } from '../approval-consent'
import { showProtectedRoomDialog } from '../protected-room-dialog'
import { isRemoteClientSender } from '../remote/remote-sender'
import type { NativeDialogCoordinator } from '../native-dialog-coordinator'
import type { RegisterAppIpcHandlersOptions } from './app-ipc-handler-options'
import { assertTrustedWorkbenchSender, trustedWorkbenchSenderIsCurrent, revealDialogParent } from './app-ipc-handler-utils'

export function roomProtectedControls(options: RegisterAppIpcHandlersOptions, dialogs: NativeDialogCoordinator) {
  const settings = async () => {
    const value = await options.store.load()
    const zh = value.locale.startsWith('zh')
    return { zh, copy: roomApprovalCopy(zh), dark: value.theme === 'dark' || value.theme === 'system' && nativeTheme.shouldUseDarkColors }
  }
  const trusted = (event: IpcMainInvokeEvent) => {
    assertTrustedWorkbenchSender(event, options.getMainWindow)
    options.assertRendererRuntimeReady()
    const parent = options.getMainWindow()
    if (!parent || parent.isDestroyed()) throw new Error('Approval window is unavailable')
    return parent
  }
  // Standing consent is desktop-only. Never take a path or dialog copy from the renderer.
  ipcMain.handle('room:daily:policy', async (event, raw: unknown) => {
    if (isRemoteClientSender(event.sender)) throw new Error('Desktop confirmation required')
    const parent = trusted(event)
    const input = DailyPolicyRequest.parse(raw)
    const lease = await options.acquireRuntimeRequestLease()
    const path = '/v1/rooms/' + encodeURIComponent(input.roomId) + '/direct/daily'
    const response = await lease.request(path)
    if (!response.ok) throw new Error(response.body)
    const before = JSON.parse(response.body) as DailyView
    const repair = input.mode === 'repair', pause = input.mode === 'paused'
    if (before.roomId !== input.roomId || before.scope !== input.scope || before.revision !== input.revision ||
        !before.workspace || (repair && !before.canRepair)) throw new Error('Project or daily policy changed')
    if (input.mode === before.mode) return { confirmed: true }
    const { copy, dark, zh } = await settings()
    const subtitle = repair ? (zh ? '允许小 Kun 自动修复' : 'Allow automatic repairs')
      : pause ? (zh ? '暂停每日巡查' : 'Pause daily checks') : (zh ? '只巡查，不修改文件' : 'Check only, without edits')
    const allowed = await dialogs.run(parent.webContents, async () => {
      if (!trustedWorkbenchSenderIsCurrent(event, parent)) return false
      revealDialogParent(parent)
      return showProtectedRoomDialog(parent, {
        title: zh ? '小 Kun 的每日待办' : 'Kun’s daily tasks', subtitle,
        body: repair ? (zh
          ? '允许小 Kun 在后台直接改写此 Git 工作区中没有本地改动的已跟踪文件，每天最多 5 项。仅限清理 JSON 尾逗号、移除测试中的 .only 和修正 NaN 严格比较。只做静态复验，不运行项目脚本，不提交或推送。'
          : 'Kun may edit unchanged tracked files in this Git workspace in the background, up to 5 tasks per day. Only JSON trailing commas, focused tests (.only), and strict NaN comparisons are eligible. Static checks only; no project scripts, commits or pushes.')
          : pause ? (zh ? '停止后续巡查和修改，保留已记录的进度。' : 'Stop future checks and edits. Keep recorded progress.')
            : (zh ? '在本地检查已跟踪的项目文件，不再自动修改。' : 'Inspect tracked files locally without making further changes.'),
        workspace: before.workspace, workspaceLabel: copy.workspace,
        footnote: zh ? '此设置持续生效，可随时在「日常巡视」中更改。' : 'This setting stays in effect until changed in Routines.',
        cancelLabel: copy.cancel, confirmLabel: copy.apply, dark, accent: repair, kind: 'permissions'
      })
    })
    if (!allowed || !trustedWorkbenchSenderIsCurrent(event, parent)) return { confirmed: false }
    const token = createApprovalConsentToken({ runtimeToken: lease.runtimeToken, approvalId: dailyConsentSubject(input),
      decision: 'allow', expiresAt: Date.now() + 30000 })
    const saved = await lease.request(path, 'PUT', JSON.stringify(input), { [KUN_APPROVAL_CONSENT_HEADER]: token })
    if (!saved.ok) throw new Error(saved.body)
    return { confirmed: true }
  })
  ipcMain.handle('room:permissions:set', async (event, raw: unknown) => {
    const parent = trusted(event)
    const { roomId, ...input } = RoomPermissionRequestSchema.extend({ roomId: z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/) }).parse(raw)
    const lease = await options.acquireRuntimeRequestLease()
    const path = '/v1/rooms/' + encodeURIComponent(roomId) + '/direct/permissions'
    const response = await lease.request(path)
    if (!response.ok) throw new Error(response.body)
    const before = JSON.parse(response.body) as RoomPermissionState
    if (before.revision !== input.expectedRevision) throw new Error('Conversation changed; reopen permission settings')
    if (input.mode === 'full-access' && before.fullAccessUnavailable) throw new Error(before.fullAccessUnavailable)
    if (input.mode === before.mode) return { confirmed: true, state: before }
    const { copy, dark } = await settings()
    // Remote clients confirm inside the browser UI; the host-side protected
    // dialog would be invisible to them, so their explicit invoke is the consent.
    const allowed = isRemoteClientSender(event.sender)
      ? true
      : await dialogs.run(parent.webContents, async () => {
        if (!trustedWorkbenchSenderIsCurrent(event, parent)) return false
        revealDialogParent(parent)
        return showProtectedRoomDialog(parent, { title: copy.changeTitle, subtitle: copy.modes[input.mode],
          body: input.mode === 'full-access' ? copy.full : input.mode === 'approve-for-me' ? copy.auto : copy.ask,
          workspaceLabel: copy.workspace, footnote: copy.next, cancelLabel: copy.cancel, confirmLabel: copy.apply, dark, accent: input.mode === 'full-access' })
      })
    if (!allowed || !trustedWorkbenchSenderIsCurrent(event, parent)) return { confirmed: false }
    const token = createApprovalConsentToken({ runtimeToken: lease.runtimeToken, approvalId: roomPermissionConsentSubject(roomId, input), decision: 'allow', expiresAt: Date.now() + 30000 })
    const saved = await lease.request(path, 'PUT', JSON.stringify(input), { [KUN_APPROVAL_CONSENT_HEADER]: token })
    if (!saved.ok) throw new Error(saved.body)
    return { confirmed: true, state: JSON.parse(saved.body) }
  })
  const decideApproval = protectedApprovalControls(options)
  return async (event: IpcMainInvokeEvent, request: KunProtectedApprovalRequest): Promise<KunProtectedApprovalResult> => {
    if (request.source !== 'user') throw new Error('Room approval requires a user decision')
    trusted(event)
    return decideApproval(event, request)
  }
}
