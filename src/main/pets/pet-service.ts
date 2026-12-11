import { defaultPetGlobalActivity, type PetGlobalActivityPreferences } from '../../shared/pets-global-activity'
import { PetGlobalActivity, PET_GLOBAL_SENDER_ID } from './pet-global-activity'
import { isNativeWaylandSession } from './pet-platform'
import { PetBottleGate } from './pet-bottle-gate'
import type { PetBottleDrop } from '../../shared/pets-bottle'
import { defaultPetVisits, type PetVisitPreferences, type PetVisitRequest } from '../../shared/pets-visits'
import type { PetSceneId } from '../../shared/pets-ensemble'
import type { PetPresenceSignal } from '../../shared/pets-interactions'
import { PetPresence } from './pet-presence'
import { PetCursorTracker } from './pet-cursor-tracker'
import { isBuiltinPetId } from '../../shared/pets-builtin'
import { defaultPetEnsemble, type PetEnsembleSettings } from '../../shared/pets-ensemble'
import { app, BrowserWindow, ipcMain, powerMonitor, screen, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { PET_IPC, petAssetUrl, type PetActionRequest, type PetActionResult, type PetActivitySnapshot, type PetOverlayBootstrap, type PetOverlayPlacement } from '../../shared/pets'
import { developmentRendererUrl, mainState } from '../main-app-context'
import { resolveNamedPreloadPath } from '../main-paths'
import { registerPetOverlayWindow } from '../renderer-trust-policy'
import { runtimeRequest } from '../main-runtime-settings'
import { petStopConflict, validatePetStop } from './pet-actions'
import { askPetChat, askPetFollowUp, settlePetFollowUp } from './pet-follow-up'
import { detectCodexHome, detectKurocatDataDir, localPetsRoot, refreshPetLibraries, resolveBuiltinPetsRoot } from './pet-importer'
import { readKurocatBlackOverride, readKurocatUserPrefs } from './pet-kurocat-importer'
import type { KuroCatSkinConfig, KuroCatUserPrefs } from '../../shared/pets-kurocat'
import { petEventAllowed, petIpcHandlers, type PetIpcEvent } from './pet-ipc'
import { bindPetAssetReader } from './pet-protocol'
import { DEFAULT_BUILTIN_PET_ID, PetStore } from './pet-store'
import { petRendererTarget } from './pet-renderer-target'
import { PetWindowController, type PetWindowLike } from './pet-window'

let active: DesktopPets | null = null

export type DesktopPets = {
  shutdown(): Promise<void>
  noteMainWindow(window: BrowserWindow | null): void
}

type DesktopPetOptions = { isFreshInstall?: boolean; getVoiceInputAvailable?: () => Promise<boolean> }

export async function startDesktopPets(options: DesktopPetOptions = {}): Promise<DesktopPets> {
  if (active) return active
  const store = new PetStore(path.join(app.getPath('userData'), 'pets'))
  await store.initialize()
  const pets = new DesktopPetRuntime(store, options)
  await pets.start(options.isFreshInstall === true)
  active = pets
  pets.noteMainWindow(mainState.mainWindow)
  return pets
}

export function attachDesktopPetWindow(window: BrowserWindow | null): void {
  active?.noteMainWindow(window)
}

export async function shutdownDesktopPets(): Promise<void> {
  const current = active
  active = null
  await current?.shutdown()
}

class DesktopPetRuntime implements DesktopPets {
  private mainWindow: BrowserWindow | null = null
  private detachMain: (() => void) | null = null
  private pendingNavigation: PetActionRequest | null = null
  private pendingSettings = false
  private snapshot: PetActivitySnapshot | null = null
  private readonly allowed = new Set<number>()
  private controller: PetWindowController | null = null
  private visitRequest: PetVisitRequest | null = null
  private visitSequence = 0
  private readonly bottleGate = new PetBottleGate()
  private globalKeyboardVerified = false
  private globalMouseVerified = false
  private kurocatPrefs: KuroCatUserPrefs | null = null
  private kurocatBlackOverride: KuroCatSkinConfig | null = null
  private readonly presence = new PetPresence((snapshot) => this.controller?.send(PET_IPC.overlayPresence, snapshot))
  private readonly cursorTracker = new PetCursorTracker({
    cursor: () => screen.getCursorScreenPoint?.() ?? { x: 0, y: 0 },
    placement: () => this.controller?.cursorTarget?.() ?? null,
    isOverlayInteractive: () => Boolean(this.controller?.isPointerInteractive?.()),
    isTypingActive: () => {
      const input = this.presence.snapshot().input
      return Boolean(input && input.kind === 'typing' && input.expiresAt > Date.now())
    },
    publish: (sample) => {
      this.controller?.setCursorOverMascot(Boolean(sample.overMascot))
      this.controller?.send(PET_IPC.overlayCursor, sample)
    }
  })

  private suspended = false
  private readonly globalActivity = new PetGlobalActivity({
    platform: process.platform,
    executable: path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'), 'native', 'pet-activity'),
    signal: (signal) => this.routePresenceSignal(PET_GLOBAL_SENDER_ID, signal),
    changed: () => {
      if (this.globalActivity.status().keyboard !== 'active') {
        this.globalKeyboardVerified = false
        this.presence.setGlobalKeyboardActive(false)
      }
      if (this.mainWindow && !this.mainWindow.isDestroyed()) this.mainWindow.webContents.send(PET_IPC.catalogChanged, {}) }
  })
  private readonly onSuspend = (): void => { this.suspended = true; this.syncGlobalActivity() }
  private readonly onResume = (): void => { this.suspended = false; this.syncGlobalActivity() }

  constructor(private readonly store: PetStore, private readonly options: DesktopPetOptions) {}

  private routePresenceSignal(senderId: number, signal: PetPresenceSignal): void {
    if (signal.type === 'mouse') {
      if (senderId === PET_GLOBAL_SENDER_ID) this.globalMouseVerified = true
      this.cursorTracker.noteMouse(senderId, signal.buttons, signal.wheel, this.globalMouseVerified)
      return
    }
    if (senderId === PET_GLOBAL_SENDER_ID && !this.globalKeyboardVerified &&
      (signal.type === 'keyboard' || (signal.type === 'input' && signal.kind === 'typing')) &&
      this.globalActivity.status().keyboard === 'active') {
      this.globalKeyboardVerified = true
      this.presence.setGlobalKeyboardActive(true)
    }
    this.presence.update(senderId, signal)
  }

  private syncGlobalActivity(): void {
    const settings = this.store.getSettings()
    const active = !this.suspended && settings.reactionsEnabled !== false && settings.overlayOpen && Boolean(this.controller?.isOpen())
    if (!active || !(settings.globalActivity ?? defaultPetGlobalActivity()).keyboard) {
      this.globalKeyboardVerified = false
      this.globalMouseVerified = false
      this.presence.setGlobalKeyboardActive(false)
    }
    this.globalActivity.configure(settings.globalActivity ?? defaultPetGlobalActivity(), active)
    this.cursorTracker.configure(active)
  }

  noteMainWindow(window: BrowserWindow | null): void {
    this.detachMain?.()
    this.detachMain = null
    this.mainWindow = window
    this.allowed.clear()
    const overlayId = this.controller?.senderId()
    if (overlayId !== null && overlayId !== undefined) this.allowed.add(overlayId)
    if (!window || window.isDestroyed()) return
    this.allowed.add(window.webContents.id)
    const onLoad = (): void => {
      if (window.isDestroyed()) return
      if (this.pendingNavigation) window.webContents.send(PET_IPC.navigationRequested, this.pendingNavigation)
      if (this.pendingSettings) window.webContents.send(PET_IPC.settingsRequested, {})
    }
    const onFocus = (): void => { this.controller?.send(PET_IPC.overlayFocused, {}) }
    const onClosed = (): void => {
      this.mainWindow = null
      this.detachMain = null
      this.controller?.close()
      this.syncGlobalActivity()
    }
    window.webContents.on('did-finish-load', onLoad)
    window.on('focus', onFocus)
    window.on('closed', onClosed)
    this.detachMain = () => {
      if (window.isDestroyed()) return
      window.webContents.removeListener('did-finish-load', onLoad)
      window.removeListener('focus', onFocus)
      window.removeListener('closed', onClosed)
    }
  }

  async start(isFreshInstall: boolean): Promise<void> {
    powerMonitor.on('suspend', this.onSuspend)
    powerMonitor.on('resume', this.onResume)
    bindPetAssetReader({ lookup: (id) => this.store.assetPath(id), libraryRoot: this.store.libraryRoot() })
    this.controller = new PetWindowController({
      platform: process.platform,
      nativeWayland: isNativeWaylandSession(process.platform, app.commandLine.getSwitchValue('ozone-platform'), process.env),
      forwardMouseEvents: process.platform !== 'linux' || process.env.KUN_PET_FORWARD_MOUSE === '1',
      createWindow: () => this.createWindow(),
      displays: () => screen.getAllDisplays().map((display) => ({
        id: String(display.id),
        workArea: display.workArea,
        scaleFactor: display.scaleFactor
      })),
      cursor: () => screen.getCursorScreenPoint(),
      layoutChanged: (layout) => this.controller?.send(PET_IPC.overlayLayoutChanged, layout),
      load: (window) => this.loadOverlay(window),
      onDisplayChange: (handler) => {
        screen.on('display-added', handler)
        screen.on('display-removed', handler)
        screen.on('display-metrics-changed', handler)
        return () => {
          screen.off('display-added', handler)
          screen.off('display-removed', handler)
          screen.off('display-metrics-changed', handler)
        }
      }
    }, async (placement) => { await this.store.setPlacement(placement) })
    this.controller.setSpriteWidth(this.store.getSettings().mascotWidthPx)
    const api = this.api()
    for (const [channel, handler] of Object.entries(petIpcHandlers(api))) {
      if (channel === PET_IPC.notifyPetBottleDrop || channel === PET_IPC.acknowledgeVisitRequest || channel === PET_IPC.updatePetPresence || channel === PET_IPC.updateActivity || channel === PET_IPC.followUpResult || channel === PET_IPC.chatResult || channel.startsWith('kun:pets:overlay:drag') || channel === PET_IPC.overlayPointer || channel === PET_IPC.overlayResize || channel === PET_IPC.overlayBounds || channel === PET_IPC.overlayOpenMain || channel === PET_IPC.overlayOpenSettings || channel === PET_IPC.overlayDragCancel) {
        ipcMain.on(channel, (event, ...args) => { void handler(toEvent(event, this.classify(event.sender.id)), ...args) })
      } else {
        ipcMain.handle(channel, (event, ...args) => handler(toEvent(event, this.classify(event.sender.id)), ...args))
      }
    }
    await this.refresh(isFreshInstall)
  }

  async shutdown(): Promise<void> {
    powerMonitor.off('suspend', this.onSuspend)
    powerMonitor.off('resume', this.onResume)
    this.globalActivity.dispose()
    this.cursorTracker.dispose()
    this.presence.dispose()
    this.detachMain?.()
    this.detachMain = null
    this.controller?.close()
    this.controller = null
    for (const channel of Object.values(PET_IPC)) {
      ipcMain.removeHandler(channel)
      ipcMain.removeAllListeners(channel)
    }
    bindPetAssetReader(null)
  }

  private api() {
    return {
      getPetGlobalActivityStatus: () => this.globalActivity.status(),
      setPetGlobalActivity: async (preferences: PetGlobalActivityPreferences) => {
        const settings = await this.store.setPetGlobalActivity(preferences)
        this.syncGlobalActivity()
        this.mainWindow?.webContents.send(PET_IPC.catalogChanged, {})
        return settings
      },
      setPetSoundEnabled: async (enabled: boolean) => {
        const settings = await this.store.setPetSoundEnabled(enabled)
        this.controller?.send(PET_IPC.overlayBootstrapChanged, this.bootstrap())
        this.mainWindow?.webContents.send(PET_IPC.catalogChanged, {})
        return settings
      },
      requestPetKeyboardAccess: async () => {
        if (!this.store.getSettings().globalActivity?.keyboard) return
        await this.globalActivity.requestKeyboardAccess()
        if (process.platform === 'darwin' && this.globalActivity.status().keyboard !== 'active') {
          await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent')
        }
      },
      notifyBottleDrop: (drop: PetBottleDrop | null) => {
        const accepted = drop === null ? null : this.bottleGate.accept(drop)
        const settings = this.store.getSettings()
        if (!settings.overlayOpen || !settings.selectedPetId || !this.controller?.isOpen()) return
        if (drop !== null && (!accepted || settings.reactionsEnabled === false)) return
        this.visitRequest = { id: `bottle-${Date.now()}-${++this.visitSequence}`,
          kind: accepted ? 'bottle' : 'clear-bottle', createdAt: accepted?.occurredAt ?? Date.now(),
          primaryId: settings.selectedPetId, ...(accepted ? { bottleCount: accepted.count } : {}) }
        this.controller.send(PET_IPC.overlayVisitRequested, this.visitRequest)
        this.controller.send(PET_IPC.overlayBootstrapChanged, this.bootstrap())
      },
      updatePresence: (senderId: number, signal: PetPresenceSignal) => {
        this.routePresenceSignal(senderId, signal)
      },
      setPetVisitPreferences: async (input: PetVisitPreferences) => {
        const settings = await this.store.setPetVisitPreferences(input)
        this.controller?.send(PET_IPC.overlayBootstrapChanged, this.bootstrap())
        this.mainWindow?.webContents.send(PET_IPC.catalogChanged, {})
        return settings
      },
      requestPetVisit: async (scene?: PetSceneId) => {
        const primary = this.store.getSettings().selectedPetId
        if (!this.store.listPets().some((pet) => pet.source === 'kun-builtin' && pet.id !== primary && pet.available)) {
          throw new Error('no visiting companion is available')
        }
        await this.store.setOverlayOpen(true)
        await this.syncOverlay()
        if (!this.store.getSettings().overlayOpen) return
        this.visitRequest = { id: `${Date.now()}-${++this.visitSequence}`, kind: 'invite', createdAt: Date.now(),
          primaryId: this.store.getSettings().selectedPetId ?? undefined, ...(scene ? { scene } : {}) }
        this.controller?.send(PET_IPC.overlayVisitRequested, this.visitRequest)
        this.controller?.send(PET_IPC.overlayBootstrapChanged, this.bootstrap())
        this.mainWindow?.webContents.send(PET_IPC.catalogChanged, {})
      },
      dismissPetVisit: async () => {
        this.visitRequest = { id: `${Date.now()}-${++this.visitSequence}`, kind: 'dismiss', createdAt: Date.now() }
        this.controller?.send(PET_IPC.overlayVisitRequested, this.visitRequest)
      },
      acknowledgeVisitRequest: (id: string) => { if (this.visitRequest?.id === id) this.visitRequest = null },
      listPets: () => Promise.resolve(this.store.listPets()),
      getSettings: () => Promise.resolve(this.store.getSettings()),
      selectPet: async (petId: string | null) => {
        const settings = await this.store.selectPet(petId)
        await this.syncOverlay()
        return settings
      },
      setOverlayOpen: async (open: boolean) => {
        if (!open) this.visitRequest = null
        const settings = await this.store.setOverlayOpen(open)
        await this.syncOverlay()
        return settings
      },
      setPetEnsemble: async (input: PetEnsembleSettings) => {
        const settings = await this.store.setPetEnsemble(input)
        this.controller?.send(PET_IPC.overlayBootstrapChanged, this.bootstrap())
        this.mainWindow?.webContents.send(PET_IPC.catalogChanged, {})
        return settings
      },
      setImportPreferences: async (input: { importCodexPets?: boolean; importKurocatPets?: boolean }) => {
        const settings = await this.store.setImportPreferences(input)
        await this.refresh()
        return settings
      },
      refresh: () => this.refresh(),
      openKunDirectory: async () => { await this.openDirectory(localPetsRoot(this.store.libraryRoot())) },
      openCodexDirectory: async () => { await this.openDirectory(path.join(detectCodexHome(), 'pets')) },
      openKurocatDirectory: async () => { await this.openDirectory(detectKurocatDataDir()) },
      interaction: async () => ({ mode: this.controller?.mode() ?? 'passthrough', note: this.controller?.policy.note ?? null }),
      updateActivity: (snapshot: PetActivitySnapshot) => {
        this.snapshot = snapshot
        this.controller?.send(PET_IPC.overlayActivity, snapshot)
      },
      bootstrap: () => Promise.resolve(this.bootstrap()),
      beginDrag: (point: { x: number; y: number }) => this.controller?.beginDrag(point),
      moveDrag: (point: { x: number; y: number }) => this.controller?.moveDrag(point),
      endDrag: (point: { x: number; y: number }) => this.controller?.endDrag(point),
      cancelDrag: () => this.controller?.cancelDrag(),
      setPointerInteractive: (interactive: boolean) => this.controller?.setPointerInteractive(interactive),
      resize: (width: number) => this.controller?.resize(width),
      finishResize: (width: number) => this.controller?.finishResize(width) ?? Promise.resolve(),
      reportBounds: (bounds: { width: number; height: number; anchorX: number; anchorY: number }) => this.controller?.reportBounds(bounds),
      performAction: (request: PetActionRequest) => this.perform(request),
      completeFollowUp: (requestId: string, result: PetActionResult) => settlePetFollowUp(requestId, result),
      startChat: (prompt: string): Promise<PetActionResult> => {
        if (!this.mainWindow || this.mainWindow.isDestroyed()) {
          return Promise.resolve({ ok: false, code: 'missing', message: '主窗口尚未准备好，请稍后重试' })
        }
        return askPetChat(this.mainWindow, prompt)
      },
      getVoiceInputAvailable: () => this.options.getVoiceInputAvailable?.() ?? Promise.resolve(false),
      setBubblesCollapsed: async (collapsed: boolean) => {
        await this.store.setBubblesCollapsed(collapsed)
        this.controller?.send(PET_IPC.overlayBootstrapChanged, this.bootstrap())
      },
      dismiss: async (key: string) => {
        await this.store.dismissNotification(key)
        this.controller?.send(PET_IPC.overlayBootstrapChanged, this.bootstrap())
      },
      recordWelcomed: (petId: string) => this.store.recordWelcomed(petId),
      takePendingNavigation: () => {
        const pending = this.pendingNavigation
        this.pendingNavigation = null
        return Promise.resolve(pending)
      },
      takePendingSettings: () => {
        const pending = this.pendingSettings
        this.pendingSettings = false
        return Promise.resolve(pending)
      },
      openMainWindow: () => this.reveal(),
      openPetSettings: () => {
        this.pendingSettings = true
        this.reveal()
        if (this.mainWindow && !this.mainWindow.isDestroyed()) this.mainWindow.webContents.send(PET_IPC.settingsRequested, {})
      },
      closeOverlay: async () => { this.visitRequest = null; await this.store.setOverlayOpen(false); this.controller?.close(); this.syncGlobalActivity() },
      allows: (event: PetIpcEvent, kinds: Array<'main' | 'overlay'>) =>
        (event.senderKind === 'main' || event.senderKind === 'overlay') &&
        kinds.includes(event.senderKind) &&
        petEventAllowed(event, this.allowed)
    }
  }

  private async perform(request: PetActionRequest) {
    if (request.type === 'follow-up') return this.deliverFollowUp(request)
    if (request.type === 'stop') {
      const stale = validatePetStop({ request, snapshot: this.snapshot })
      if (stale) return stale
      const current = await mainState.store.load()
      const result = await runtimeRequest(
        current,
        `/v1/threads/${encodeURIComponent(request.threadId)}/turns/${encodeURIComponent(request.turnId)}/interrupt`,
        { method: 'POST', body: JSON.stringify({ discard: false }) }
      )
      const conflict = petStopConflict(result.status)
      if (conflict) return conflict
      return { ok: true as const }
    }
    this.pendingNavigation = request
    this.reveal()
    this.mainWindow?.webContents.send(PET_IPC.navigationRequested, request)
    return { ok: true as const }
  }

  private deliverFollowUp(request: Extract<PetActionRequest, { type: 'follow-up' }>) {
    const prompt = request.prompt.trim()
    const known = this.snapshot?.items.some((item) => item.threadId === request.threadId)
    if (!known || !prompt || prompt.length > 16_000 || !this.mainWindow || this.mainWindow.isDestroyed()) {
      return Promise.resolve({ ok: false as const, code: 'rejected' as const, message: '无法发送跟进消息' })
    }
    return askPetFollowUp(this.mainWindow, request)
  }

  private reveal(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    if (this.mainWindow.isMinimized()) this.mainWindow.restore()
    this.mainWindow.show()
  }

  private async refresh(isFreshInstall = false) {
    const settings = this.store.getSettings()
    const kurocatHome = detectKurocatDataDir()
    const [prefs, blackOverride] = await Promise.all([
      readKurocatUserPrefs(kurocatHome),
      readKurocatBlackOverride(kurocatHome)
    ])
    this.kurocatPrefs = prefs
    this.kurocatBlackOverride = blackOverride
    const report = await refreshPetLibraries({
      store: this.store,
      builtinRoot: resolveBuiltinPetsRoot({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() }),
      localRoot: localPetsRoot(this.store.libraryRoot()),
      codexHome: detectCodexHome(),
      importCodexPets: settings.importCodexPets,
      kurocatHome,
      importKurocatPets: settings.importKurocatPets !== false
    })
    const defaultImported = [...report.imported, ...report.updated, ...report.unchanged]
      .some((pet) => pet.id === DEFAULT_BUILTIN_PET_ID)
    if (defaultImported) await this.store.applyFirstRunDefault(isFreshInstall)
    this.mainWindow?.webContents.send(PET_IPC.catalogChanged, {})
    await this.syncOverlay()
    return report
  }

  private async syncOverlay(): Promise<void> {
    const settings = this.store.getSettings()
    if (!settings.overlayOpen || !settings.selectedPetId || !this.store.getManifest(settings.selectedPetId)) {
      this.controller?.close()
      this.syncGlobalActivity()
      return
    }
    const saved = savedPlacement(this.store)
    await this.controller?.openAtSaved(saved)
    this.syncGlobalActivity()
    const overlayId = this.controller?.senderId()
    if (overlayId !== null && overlayId !== undefined) this.allowed.add(overlayId)
    this.controller?.send(PET_IPC.overlayBootstrapChanged, this.bootstrap())
    if (this.snapshot) this.controller?.send(PET_IPC.overlayActivity, this.snapshot)
  }

  private bootstrap(): PetOverlayBootstrap {
    const settings = this.store.getSettings()
    const manifest = settings.selectedPetId ? this.store.getManifest(settings.selectedPetId) : null
    const kurocatSkin = manifest?.kurocatSkin ?? (manifest?.id === 'kun:kurocat' ? this.kurocatBlackOverride : null)
    return {
      petId: manifest?.id ?? null,
      displayName: manifest?.displayName ?? null,
      description: manifest?.description ?? null,
      spriteVersionNumber: manifest?.spriteVersionNumber ?? 1,
      spritesheetUrl: manifest ? petAssetUrl(manifest.id, manifest.sourceFingerprint) : null,
      mascotWidthPx: settings.mascotWidthPx,
      isOpen: Boolean(settings.overlayOpen && this.controller?.isOpen()),
      welcomedPetIds: settings.welcomedPetIds,
      dismissedNotificationKeys: settings.dismissedNotificationKeys,
      interactionMode: this.controller?.mode() ?? 'passthrough',
      interactionNote: this.controller?.policy.note ?? null,
      bubblesCollapsed: settings.bubblesCollapsed === true,
      ensemble: settings.ensemble ?? defaultPetEnsemble(),
      interactions: manifest?.interactions,
      presence: this.presence.snapshot(),
      reactionsEnabled: settings.reactionsEnabled !== false,
      soundEnabled: settings.soundEnabled !== false,
      kurocatSkin,
      kurocatPrefs: this.kurocatPrefs,
      visits: settings.visits ?? defaultPetVisits(),
      visitRequest: this.visitRequest,
      ensemblePets: this.store.listPets().filter((pet) => pet.source === 'kun-builtin' && isBuiltinPetId(pet.sourceId)),
      layout: this.controller?.layout(),
      ...(this.snapshot ? { activitySnapshot: this.snapshot } : {})
    }
  }

  private createWindow(): PetWindowLike {
    const window = new BrowserWindow({
      width: 220,
      height: 260,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      focusable: true,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        preload: resolveNamedPreloadPath(app.getAppPath(), 'pet-overlay'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        autoplayPolicy: 'no-user-gesture-required'
      }
    })
    const contentsId = window.webContents.id
    this.allowed.add(contentsId)
    const unregisterOverlay = registerPetOverlayWindow(window)
    window.on('closed', () => { unregisterOverlay(); this.allowed.delete(contentsId); this.syncGlobalActivity() })
    return window as unknown as PetWindowLike
  }

  private loadOverlay(window: PetWindowLike): Promise<void> {
    const target = petRendererTarget({ appPath: app.getAppPath(), developmentUrl: developmentRendererUrl() })
    return target.kind === 'file' ? window.loadFile(target.path) : window.loadURL(target.url)
  }

  private async openDirectory(dir: string): Promise<void> {
    await mkdir(dir, { recursive: true })
    await shell.openPath(dir)
  }

  private classify(senderId: number): 'main' | 'overlay' | 'other' {
    if (this.mainWindow && !this.mainWindow.isDestroyed() && this.mainWindow.webContents.id === senderId) return 'main'
    if (this.controller?.senderId() === senderId) return 'overlay'
    return 'other'
  }
}

function savedPlacement(store: PetStore): Pick<PetOverlayPlacement, 'displayId' | 'windowBounds' | 'petCenter'> | null {
  const settings = store.getSettings()
  const placement = Object.values(settings.placementByDisplay)[0]
  return placement ? { displayId: placement.displayId, windowBounds: placement.windowBounds, petCenter: placement.petCenter } : null
}

function toEvent(event: IpcMainInvokeEvent | IpcMainEvent, senderKind: 'main' | 'overlay' | 'other'): PetIpcEvent {
  return {
    senderId: event.sender.id,
    isMainFrame: event.senderFrame === event.sender.mainFrame,
    senderKind
  }
}
