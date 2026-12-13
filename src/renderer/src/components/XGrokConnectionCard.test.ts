// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkApp, fetchAppConnection, type AppConnectionView } from '../agent/app-connections-client'
import { XGrokConnectionCard } from './XGrokConnectionCard'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../agent/app-connections-client', () => ({
  fetchAppConnection: vi.fn(), checkApp: vi.fn(), cancelXAuthorization: vi.fn(),
  connectApp: vi.fn(), disconnectApp: vi.fn(), pollXAuthorization: vi.fn()
}))

const missing: AppConnectionView = {
  presetId: 'x', appId: 'x', name: 'X (Grok CLI)', kind: 'native_x_grok',
  platformSupported: true, availability: 'ready', installed: false,
  accountStatus: 'disconnected', transportStatus: 'unknown', toolCount: 0, revision: 0
}
const copy = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined)
const openExternal = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined)
let container: HTMLDivElement
let root: Root
let clipboard: PropertyDescriptor | undefined

function action(label: string) {
  return [...container.querySelectorAll('button')].find((button) => button.textContent === label)
}

async function render(platform: string, initialConnection?: AppConnectionView) {
  vi.stubGlobal('kunGui', { platform, openExternal })
  await act(async () => { root.render(createElement(XGrokConnectionCard, { initialConnection })) })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
  vi.unstubAllGlobals()
})

describe('X Grok installation guidance', () => {
  it('offers the macOS installer and switches to Connect after a successful recheck', async () => {
    vi.mocked(fetchAppConnection).mockResolvedValue(missing)
    vi.mocked(checkApp).mockResolvedValue({ ...missing, installed: true })
    await render('darwin')

    expect(action('roomsAppsAuthorize')).toBeUndefined()
    await act(async () => action('roomsXCopyInstallCommand')!.click())
    expect(copy).toHaveBeenCalledWith('curl -fsSL https://x.ai/cli/install.sh | bash -s -- 1.0.106')
    const guide = container.querySelector('a')!
    await act(async () => guide.click())
    expect(openExternal).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/github\.com\/xai-org\/grok-build\/.+#installation$/))

    await act(async () => action('roomsXRecheckCli')!.click())
    expect(checkApp).toHaveBeenCalledWith('x')
    expect(action('roomsAppsAuthorize')).toBeDefined()
    expect(action('roomsXCopyInstallCommand')).toBeUndefined()
  })

  it('shows a PowerShell command on Windows', async () => {
    await render('win32', missing)
    expect(container.textContent).toContain('roomsXInstallPowerShell')
    expect(container.querySelector('code')?.textContent).toBe("$env:GROK_VERSION = '1.0.106'; irm https://x.ai/cli/install.ps1 | iex")
  })

  it('links to version instructions for an existing incompatible installation', async () => {
    await render('linux', { ...missing, installed: true, accountStatus: 'error', errorCode: 'unsupported_cli' })
    expect(container.querySelector('a')?.href).toContain('docs.grok.com/build/whats-new#how-do-i-go-back-to-an-earlier-version')
    expect(action('roomsXCopyInstallCommand')).toBeUndefined()
    expect(action('roomsAppsReconnect')).toBeDefined()
  })
})
