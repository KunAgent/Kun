import { readFile } from 'node:fs/promises'
import type { BrowserWindowConstructorOptions } from 'electron'

// A signed control package can roll back independently of Electron. Older viewers need their own OS title bar.
export async function viewerTitleBar(entry: string, platform: NodeJS.Platform = process.platform) {
  const html = await readFile(entry, 'utf8')
  if (!html.includes('<meta name="kun-window" content="integrated">')) return { frame: undefined, options: {} }
  const mac = platform === 'darwin'
  const options: BrowserWindowConstructorOptions = {
    titleBarStyle: 'hidden', autoHideMenuBar: true, backgroundColor: '#10151d',
    ...(mac ? { trafficLightPosition: { x: 20, y: 14 } }
      : { titleBarOverlay: { color: '#d8dde1', symbolColor: '#36434b', height: 40 } })
  }
  // Older integrated title bars have no way to leave a compact window.
  const mini = html.includes('id="mini-toggle"') && html.includes('data-mini="false"')
  return { frame: mac ? 'mac' as const : 'overlay' as const, options, mini }
}
