// 必须是第一个 import:把旧品牌前缀的 localStorage 键拷贝到新前缀,
// 后面的 store 模块在 import 阶段就会读这些键。
import './lib/legacy-local-storage-migration'
import React from 'react'
import ReactDOM from 'react-dom/client'
// First-screen sheets only. Settings/Write/Workflow/canvas sheets ship in
// styles/deferred-surfaces.css and load after the first frame (loadDeferredSurfaceStyles).
import './index.css'
import './styles/base-shell.css'
import './styles/startup-gate.css'
import './styles/kun-loader.css'
import './styles/markdown-code.css'
import './styles/neutral-polish.css'
import {
  applyCursorSpotlight,
  applyDocumentLocale,
  applyStreamingTextEffect,
  initializeStartupTheme
} from './lib/apply-theme'
import { isAppLocale } from '@shared/app-locales'
import { applyCachedColorPalette } from './lib/color-palettes'
import { installCursorSpotlightTracking } from './lib/cursor-spotlight'
import { installDataMigrationRendererRpc } from './data-migration/renderer-state-rpc'
import { resolveDesktopTitleBarMode, usesWindowsFusedTitleBar } from '@shared/desktop-title-bar'
import { whenDesktopStartupReady } from './lib/desktop-startup-ready'
import { StartupGate } from './StartupGate'
import { installProviderMutationFlushHandler } from './services/provider-mutation-flush-service'

const resolvedPlatform = window.kunGui?.platform ?? 'unknown'
const resolvedDesktopTitleBarMode = window.kunGui?.desktopTitleBarMode
  ?? resolveDesktopTitleBarMode(resolvedPlatform, false)
document.documentElement.dataset.platform = resolvedPlatform
document.documentElement.dataset.desktopTitleBar = resolvedDesktopTitleBarMode
if (window.kunGui?.isRemoteWeb === true) document.documentElement.dataset.remoteWeb = 'true'
const widgetAppId = new URLSearchParams(window.location.search).get('widgetApp')
const storageRelocationMode = new URLSearchParams(window.location.search).get('storageRelocation') === '1'
const runtimeMigrationRecoveryMode = new URLSearchParams(window.location.search).get('runtimeMigrationRecovery') === '1'
const missionControlPopoutMode = new URLSearchParams(window.location.search).get('popout') === '1'
if (
  window.kunGui?.isRemoteWeb !== true &&
  !widgetAppId &&
  !storageRelocationMode &&
  !runtimeMigrationRecoveryMode &&
  !missionControlPopoutMode &&
  usesWindowsFusedTitleBar(resolvedPlatform, resolvedDesktopTitleBarMode)
) {
  document.documentElement.dataset.windowsFusedTitleBar = 'on'
}
if (!widgetAppId) void whenDesktopStartupReady()
  .then(() => import('./components/rooms/art-asset-store'))
  .then(({ startArtUpdates }) => startArtUpdates())
  .catch((error: unknown) => console.warn('[kun-gui] art updates unavailable:', error))
initializeStartupTheme()
applyCachedColorPalette()
applyCursorSpotlight(true)
applyStreamingTextEffect()
installCursorSpotlightTracking()
if (!storageRelocationMode && !runtimeMigrationRecoveryMode && !missionControlPopoutMode && !widgetAppId) {
  installDataMigrationRendererRpc()
  window.kunGui?.widgetApps?.onCompose?.(request => {
    void import('./app-surfaces/widget-apps/widget-app-follow-up')
      .then(({ sendWidgetAppFollowUp }) => sendWidgetAppFollowUp(request)).catch(() => false)
      .then(sent => window.kunGui.widgetApps.composed(request.requestId, sent))
  })
}
if (!missionControlPopoutMode && !widgetAppId) {
  installProviderMutationFlushHandler()
  // The popout owns no chat thread, so it must not claim activity foreground.
  // Foreground reporting needs the chat store and the runtime provider, so it
  // is imported after the first frame instead of joining the startup chunk.
  afterFirstPaint(() => {
    void import('./store/activity-foreground')
      .then(({ startActivityForegroundReporting }) => {
        startActivityForegroundReporting()
      })
      .catch((error: unknown) => {
        console.warn('[kun-gui] activity foreground reporting unavailable:', error)
      })
  })
}
// Recovery boot views are built from the deferred sheets, so they load them up
// front; every other window can wait for the first frame.
if (storageRelocationMode || runtimeMigrationRecoveryMode) loadDeferredSurfaceStyles()
else afterFirstPaint(loadDeferredSurfaceStyles)

/** Runs `task` once the first frame is on screen, so it cannot delay that paint. */
function afterFirstPaint(task: () => void): void {
  if (typeof window.requestAnimationFrame !== 'function') {
    window.setTimeout(task, 0)
    return
  }
  window.requestAnimationFrame(() => window.requestAnimationFrame(task))
}

/**
 * Settings, Write, Workflow and canvas chrome are large CSS sheets that no
 * first screen uses; a late chunk keeps their parse out of first paint while
 * still covering every window mode (all of them load it unconditionally).
 */
function loadDeferredSurfaceStyles(): void {
  void import('./styles/deferred-surfaces').catch((error: unknown) => {
    console.warn('[kun-gui] deferred surface styles unavailable:', error)
  })
}

// The renderer owns exactly one React root for the whole app lifecycle.
// Startup phases, boot views, and the workbench all render through StartupGate.
const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('Missing root element')
const reactRoot = ReactDOM.createRoot(rootElement)

void bootstrap().catch((error: unknown) => {
  // The i18n chunk (or anything else awaited before the first render) failed,
  // so React never mounted. Render a minimal non-React error view with retry.
  renderBootstrapFailure(rootElement, error)
})

async function bootstrap(): Promise<void> {
  const { default: i18n } = await import('./i18n')
  if (widgetAppId) {
    const locale = new URLSearchParams(window.location.search).get('lang')
    if (isAppLocale(locale)) {
      await i18n.changeLanguage(locale)
      applyDocumentLocale(locale)
    }
    const { WidgetAppWindow } = await import('./app-surfaces/widget-apps/WidgetAppWindow')
    reactRoot.render(<WidgetAppWindow id={widgetAppId} />)
    return
  }
  if (missionControlPopoutMode) {
    const { MissionControlPopoutView } = await import(
      './components/mission-control/MissionControlPopoutView'
    )
    reactRoot.render(
      <React.StrictMode>
        <MissionControlPopoutView />
      </React.StrictMode>
    )
    return
  }
  reactRoot.render(
    <React.StrictMode>
      <StartupGate
        storageRelocationMode={storageRelocationMode}
        runtimeMigrationRecoveryMode={runtimeMigrationRecoveryMode}
      />
    </React.StrictMode>
  )
}

function renderBootstrapFailure(target: HTMLElement, error: unknown): void {
  const message = error instanceof Error && error.message ? error.message : String(error)
  const view = document.createElement('main')
  view.style.cssText =
    'min-height:100vh;display:flex;align-items:center;justify-content:center;' +
    'background:#f7f7f8;color:#1f2329;font-family:system-ui,sans-serif;padding:2rem;'

  const card = document.createElement('section')
  card.style.cssText =
    'max-width:28rem;display:flex;flex-direction:column;align-items:center;gap:1rem;' +
    'border:1px solid #e2e3e6;border-radius:1rem;background:#ffffff;padding:2rem;text-align:center;'

  const title = document.createElement('h1')
  title.textContent = 'Failed to start Kun'
  title.style.cssText = 'font-size:1rem;font-weight:600;margin:0;'

  const detail = document.createElement('p')
  detail.textContent = message
  detail.style.cssText = 'font-size:0.8125rem;color:#6b7280;word-break:break-word;margin:0;'

  const retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = 'Retry'
  retry.style.cssText =
    'min-height:2.25rem;padding:0.5rem 1rem;border-radius:9999px;border:none;' +
    'background:#1f2329;color:#ffffff;font-size:0.8125rem;font-weight:500;cursor:pointer;'
  retry.addEventListener('click', () => window.location.reload())

  card.append(title, detail, retry)
  view.append(card)
  target.replaceChildren(view)
}
