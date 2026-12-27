import { app, BrowserWindow, desktopCapturer, dialog } from 'electron'
import { withFileConsent } from './file-consent'
import { pickWindow, windowChoices } from './window-share'

// No renderer IPC, thumbnails, window IDs or titles cross the host boundary. Block input
// from every remote desktop helper while a local consent dialog is on screen.
export async function requestSharedWindow(current: () => boolean) {
  const zh = app.getLocale().startsWith('zh')
  const list = async () => windowChoices(await desktopCapturer.getSources({
    types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false
  }), BrowserWindow.getAllWindows().map(w => w.getMediaSourceId()))
  return withFileConsent(async () => {
    const abort = new AbortController()
    const timeout = setTimeout(() => abort.abort(), 10000)
    const guard = setInterval(() => { if (!current()) abort.abort() }, 150)
    try {
      return await pickWindow(list, async windows => {
        let offset = 0
        while (current() && !abort.signal.aborted) {
          const batch = windows.slice(offset, offset + 5)
          const more = windows.length > 5
          const names = batch.map((s, i) => `${i + 1}. ${s.name.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069&]/gu, ' ').slice(0, 90)}`)
          const { response } = await dialog.showMessageBox({
            type: 'question', title: 'Kun', signal: abort.signal, defaultId: 0, cancelId: 0,
            message: zh ? '已授权的手机请求查看一个窗口' : 'An authorized phone wants to view one window',
            detail: (zh ? '仅分享所选窗口的画面。10 秒未选择将取消。' : 'Video only. Cancels after 10 seconds.') + '\n\n' + names.join('\n'),
            buttons: [zh ? '取消' : 'Cancel', ...batch.map((_, i) => String(i + 1)), ...(more ? [zh ? '下一页' : 'Next'] : [])]
          })
          if (response <= 0) return -1
          if (response <= batch.length) return offset + response - 1
          offset = offset + 5 < windows.length ? offset + 5 : 0
        }
        return -1
      }, () => current() && !abort.signal.aborted)
    } finally { clearTimeout(timeout); clearInterval(guard) }
  })
}
