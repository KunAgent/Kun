import { BrowserWindow, screen, session } from 'electron'
import { markProtectedWindowContents } from '../protected-window-contents'

export type Annotation = {
  shape: 'circle' | 'rectangle' | 'arrow' | 'clear'
  position?: 'center' | 'left' | 'right' | 'top' | 'bottom'
  color?: 'red' | 'blue' | 'green' | 'yellow'
}

const positions = { center: [50, 50], left: [22, 50], right: [78, 50], top: [50, 22], bottom: [50, 78] }
const colors = { red: '#ff354f', blue: '#2196ff', green: '#21ea85', yellow: '#ffdf24' }
const shapes = {
  circle: '<circle cx="100" cy="100" r="74"/>',
  rectangle: '<rect x="10" y="42" width="180" height="116" rx="12"/>',
  arrow: '<path d="M20 180 L100 100 M47 100 H100 V153"/>'
}

function page({ shape, position = 'center', color = 'red' }: Annotation) {
  if (shape === 'clear' || !Object.hasOwn(shapes, shape) || !Object.hasOwn(positions, position) ||
    !Object.hasOwn(colors, color)) throw new Error('Invalid annotation')
  const [x, y] = positions[position]
  const html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
    <style>
      body { margin:0; overflow:hidden; background:rgba(7,14,30,.13); pointer-events:none }
      svg { position:absolute; left:${x}%; top:${y}%; width:34vmin; height:34vmin;
        transform:translate(-50%,-50%); fill:none; stroke:${colors[color]}; stroke-width:6;
        stroke-linecap:round; stroke-linejoin:round; filter:drop-shadow(0 0 2px white) drop-shadow(0 2px 4px #000b);
        animation:pulse .85s ease-in-out infinite alternate }
      @keyframes pulse { to { stroke-width:9; transform:translate(-50%,-50%) scale(1.09) } }
    </style><svg viewBox="0 0 200 200">${shapes[shape]}</svg>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

// Reuse one memory-only partition rather than retaining a session per drawing.
function isolatedSession() {
  const isolated = session.fromPartition('kundive-annotation', { cache: false })
  isolated.setPermissionCheckHandler(() => false)
  isolated.setPermissionRequestHandler((_sender, _permission, reply) => reply(false))
  isolated.webRequest.onBeforeRequest(({ url }, reply) => reply({ cancel: !url.startsWith('data:') }))
  return isolated
}

export function createAnnotationOverlay() {
  let active: BrowserWindow | undefined
  function clear() {
    const window = active
    active = undefined
    if (window && !window.isDestroyed()) window.destroy()
  }

  async function show(input: Annotation): Promise<void> {
    if (input.shape === 'clear') return clear()
    const url = page(input)
    clear()
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const window = new BrowserWindow({
      ...display.bounds, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      show: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, fullscreenable: false,
      movable: false, resizable: false, roundedCorners: false, enableLargerThanScreen: true,
      webPreferences: {
        session: isolatedSession(), sandbox: true, contextIsolation: true, nodeIntegration: false,
        javascript: false, webSecurity: true, webviewTag: false, devTools: false, spellcheck: false,
        navigateOnDragDrop: false
      }
    })
    active = window
    const closed = new Promise<void>(resolve => window.once('closed', () => {
      if (active === window) active = undefined
      resolve()
    }))
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const contents = window.webContents
      markProtectedWindowContents(contents)
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      contents.on('will-navigate', event => event.preventDefault())
      contents.once('render-process-gone', () => { if (active === window) clear() })
      window.setIgnoreMouseEvents(true)
      window.setAlwaysOnTop(true, 'screen-saver')
      if (process.platform === 'darwin') {
        window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
      }
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Annotation load timed out')), 5000)
      })
      await Promise.race([window.loadURL(url), closed, timeout])
      if (active === window && !window.isDestroyed()) window.showInactive()
    } catch (error) {
      // Destroying a superseded window may abort its outstanding navigation.
      if (active !== window) return
      clear()
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
  return { show, clear }
}
