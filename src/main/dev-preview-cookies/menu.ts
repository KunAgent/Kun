import { dialog, Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import type { DevPreviewCookieMenuRequest, DevPreviewCookieResult } from '../../shared/dev-preview-cookies'
import { browserProfiles, readCookieFile, readSelectedProfile, type BrowserProfile } from './sources'
import { updateSiteCookies, type CookieSite } from './site'

type Choice = BrowserProfile | 'file' | 'clear' | 'cancel'

// A workbench IPC call only opens the menu. The native item click, with the
// verified destination visible, authorizes exactly one operation.
function chooseSource(
  window: BrowserWindow, site: CookieSite, anchor: DevPreviewCookieMenuRequest, zh: boolean
): Promise<Choice> {
  return new Promise((resolve) => {
    const profiles = browserProfiles()
    const template: MenuItemConstructorOptions[] = [
      { enabled: false, label: zh ? '导入 ' + site.hostname + ' 的 Cookie' : 'Import cookies for ' + site.hostname },
      { enabled: false, label: zh ? '侧栏登录态跨工作区共享，导入可能切换账号' : 'May switch sidebar accounts across workspaces.' },
      { type: 'separator' },
      ...profiles.map(profile => ({
        label: profile.label,
        click: () => resolve(profile)
      })),
      ...(profiles.length ? [{ type: 'separator' as const }] : []),
      {
        label: zh ? '从文件导入…  (.json / .txt)' : 'Import from file…  (.json / .txt)',
        click: () => resolve('file')
      },
      { type: 'separator' },
      {
        label: zh ? '清除 Kun 中此网站的 Cookie…' : 'Clear this site’s cookies in Kun…',
        click: () => resolve('clear')
      }
    ]
    const scale = window.webContents.getZoomFactor()
    const [width] = window.getContentSize()
    // Leave space for the native menu to open inside a right-docked sidebar.
    const x = Math.max(0, Math.min(Math.round(anchor.x * scale), width - 320))
    Menu.buildFromTemplate(template).popup({
      window, x, y: Math.round(anchor.y * scale),
      callback: () => setImmediate(() => resolve('cancel'))
    })
  })
}

export async function runCookieMenu(
  window: BrowserWindow,
  guest: Electron.WebContents,
  site: CookieSite,
  anchor: DevPreviewCookieMenuRequest,
  zh: boolean,
  current: () => boolean
): Promise<DevPreviewCookieResult> {
  const choice = await chooseSource(window, site, anchor, zh)
  if (choice === 'cancel') return { status: 'cancelled' }
  if (!current()) return { status: 'changed' }

  const store = guest.session.cookies
  if (choice === 'clear') {
    const result = await dialog.showMessageBox(window, {
      type: 'warning', defaultId: 0, cancelId: 0,
      buttons: zh ? ['取消', '清除 Cookie'] : ['Cancel', 'Clear cookies'],
      message: zh ? '清除 ' + site.hostname + ' 的 Cookie？' : 'Clear cookies for ' + site.hostname + '?',
      detail: zh
        ? '这会清除 Kun 侧边浏览器中适用于当前主机的 Cookie，包括与其他子域共享的 Cookie。其他浏览器不受影响。'
        : 'This clears cookies for this host in the Kun sidebar, including cookies shared with other subdomains. Other browsers are unaffected.'
    })
    if (result.response !== 1) return { status: 'cancelled' }
    if (!current()) return { status: 'changed' }
    return updateSiteCookies(store, site, 'clear', current)
  }

  let cookies
  if (choice === 'file') {
    const selected = await dialog.showOpenDialog(window, {
      title: zh ? '导入 ' + site.hostname + ' 的 Cookie' : 'Import cookies for ' + site.hostname,
      buttonLabel: zh ? '导入并刷新' : 'Import and reload',
      properties: ['openFile'],
      filters: [{ name: 'Cookie JSON / Netscape cookies.txt', extensions: ['json', 'txt'] }]
    })
    if (selected.canceled || !selected.filePaths[0]) return { status: 'cancelled' }
    if (!current()) return { status: 'changed' }
    try {
      cookies = await readCookieFile(selected.filePaths[0])
    } catch {
      return { status: 'invalidFile' }
    }
  } else {
    cookies = await readSelectedProfile(choice, site)
    if (cookies === 'locked') return { status: 'locked' }
  }
  if (!current()) return { status: 'changed' }
  return updateSiteCookies(store, site, cookies, current)
}
