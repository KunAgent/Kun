import { app, shell, systemPreferences } from 'electron'
import { z } from 'zod'
import type { AppSettingsV1 } from '../../shared/app-settings'
import { APP_LOCALES, type AppLocale } from '../../shared/app-locales'
import { isDesktopBrowserTask, KUNDIVE_LIVE_MODELS } from '../../shared/kundive'
import { kundiveIntent } from '../../shared/kundive-intent'
import type { DictationEvent, KundiveConfig, KundivePermissions, KundiveSelection, KundiveState, KundiveTask } from '../../shared/kundive'
import { getComputerUsePermissions } from '../services/computer-use-permissions'
import { authorityChanged, enabled, type KundiveHost } from './host'
import { createDictation, microphoneAccess } from './dictation'
import { KundiveDrive } from './drive'
import { CallGuard } from './call-guard'
import { AsrLive } from './asr-live'
import { FrameReview } from './frame-review'
import { LiveGrant, liveEnd, liveOffer } from './live'
import type { DesktopMark } from '../../shared/kundive'
import type { KundivePorts } from './ports'
import { supportsKundiveHelper } from './helper'
import { createKundiveNative } from './native'
import { readCatalog, requestStep, sameCatalog, sameSelection, selectionSchema, type Catalog } from './runtime'
import { KundiveSession } from './session'
import { audioSchema, speechInfo, transcribe } from './speech'
import { windowsSpeechLanguages } from './windows-speech'

declare const __KUNDIVE_M3_ACCEPTED__: boolean
declare const __KUNDIVE_WINDOWS_ACCEPTED__: boolean
function operationBlock(settings: AppSettingsV1): KundiveConfig['operationBlock'] {
  const kun = settings.agents.kun
  const accepted = process.platform === 'win32'
    ? typeof __KUNDIVE_WINDOWS_ACCEPTED__ !== 'undefined' && __KUNDIVE_WINDOWS_ACCEPTED__ === true
    : process.platform === 'darwin' && typeof __KUNDIVE_M3_ACCEPTED__ !== 'undefined' && __KUNDIVE_M3_ACCEPTED__ === true
  if (!accepted || !app.isPackaged) return 'build'
  if (kun.sandboxMode !== 'danger-full-access' || !['always', 'on-request', 'untrusted', 'auto'].includes(kun.approvalPolicy)) return 'policy'
}

const destinationSchema = z.strictObject({
  desktop: z.literal(true).optional(), windowId: z.int().nonnegative(), mode: z.enum(['guide', 'rehearse', 'operate']),
  controls: z.boolean(), image: z.boolean(), selection: selectionSchema, revision: z.int().nonnegative()
})
const validScope = (task: z.infer<typeof destinationSchema>) =>
  task.desktop
    ? (process.platform === 'win32' || process.platform === 'darwin') && task.windowId === 0 && task.controls
    : task.windowId > 0 && (task.controls || task.image) && (task.mode !== 'operate' || task.controls)
// Only the local, fixed browser action can run without a configured model.
// Drive and every task that can read a window still require a pinned selection.
// Settings may retain a provider or account while its model is being selected.
// Even for a local action, match that exact snapshot again in validate().
const taskSchema = destinationSchema.extend({
  selection: z.strictObject({
    providerId: selectionSchema.shape.providerId.or(z.literal('')),
    accountId: selectionSchema.shape.accountId.or(z.literal('')),
    model: selectionSchema.shape.model.or(z.literal(''))
  }),
  instruction: z.string().trim().min(1).max(4000), includePrevious: z.literal(true).optional()
}).refine(task => validScope(task) && (!task.includePrevious || (!task.desktop && task.mode !== 'operate')) &&
  (isDesktopBrowserTask(task) || selectionSchema.safeParse(task.selection).success))
const driveSchema = destinationSchema.extend({
  language: z.enum(APP_LOCALES).optional(), rememberFrames: z.literal(true).optional(),
  keepListening: z.literal(true).optional(), wakeWord: z.literal(true).optional(),
  asrLive: z.strictObject({ microphone: z.literal(true), speak: z.boolean() }).optional()
}).refine(input => validScope(input) && (!input.rememberFrames || (!input.desktop && input.image)) &&
  (!input.keepListening || !input.desktop) &&
  (!input.asrLive || (!!input.language && !input.desktop && (input.mode === 'guide' || input.controls))))
const liveSchema = z.strictObject({
  id: z.string().uuid(), windowId: z.int().positive(), revision: z.int().nonnegative(),
  selection: selectionSchema.extend({ model: z.enum(KUNDIVE_LIVE_MODELS) }),
  microphone: z.literal(true), image: z.literal(true), keepListening: z.literal(true).optional(),
  drive: z.strictObject({
    selection: selectionSchema, mode: z.enum(['rehearse', 'operate']),
    controls: z.literal(true), language: z.enum(APP_LOCALES),
    wakeWord: z.literal(true).optional(), matchTarget: z.literal(true).optional()
  }).optional()
})
const dictationSchema = z.union([
  z.strictObject({ id: z.int().positive(), action: z.literal('begin'), language: z.enum(APP_LOCALES).optional() }),
  z.strictObject({ id: z.int().positive(), action: z.enum(['finish', 'cancel']) })
])

function selected(settings: AppSettingsV1): KundiveSelection {
  const { providerId, accountId, model } = settings.agents.kun.lab.kundive ?? { providerId: '', accountId: '', model: '' }
  return { providerId, accountId, model }
}

export function createController(host: KundiveHost, current: () => boolean, publish: (state: KundiveState) => void,
  configChanged: () => void, selectionSaved: (selection: KundiveSelection) => void,
  focused: () => boolean, onDictation: (event: DictationEvent) => void,
  overlay?: { show(mark: DesktopMark): Promise<void>; clear(): void }) {
  const opened = new Set<keyof KundivePermissions>()
  let life = new AbortController()
  const guard = new CallGuard()
  const listeningAllowed = () => focused() || guard.active
  const dictation = createDictation(() => current() && listeningAllowed(), onDictation)
  let locale: AppLocale | undefined
  let languages: AppLocale[] | undefined
  let catalog: Catalog | undefined
  let microphone: string | undefined
  let audio: AbortController | undefined
  let busy = false
  let nextId = 0
  // Never reuse a helper handle after stop/restart, even if its next list starts at 1 again.
  const targets = new Map<number, number>()
  // The grant occupies the exclusive slot even while no window has been routed.
  let chosen: (Omit<KundiveTask, 'instruction' | 'includePrevious'> & { localBrowser?: boolean }) | undefined
  let replySelection: KundiveSelection | undefined
  let live: LiveGrant | undefined
  let liveList = false
  let drive: KundiveDrive | undefined
  let driveLanguage: AppLocale | undefined
  let asr: AsrLive | undefined
  let handoffTimeout: ReturnType<typeof setTimeout> | undefined
  let driveTimeout: ReturnType<typeof setTimeout> | undefined
  const native = createKundiveNative(event => {
    if (event !== 'takeover') targets.clear()
    if (live) return stop(event === 'lost' ? 'stale' : undefined)
    session.onNativeEvent(event)
    if (event === 'takeover') drive?.pause('human')
    else if (drive) stop(event === 'lost' ? 'stale' : undefined)
  })
  let frames: FrameReview | undefined
  const ports: KundivePorts = {
    native, reserveInput: () => live?.reserveNative(),
    rememberImage(image, at) { frames?.keep(image, at) },
    publish(state) {
      // A plan may finish after blur. Retire the pending native observation
      // before exposing an approval ID, even for a newly spoken instruction.
      if (drive && state.phase === 'approval' && !focused()) return drive.pause('human')
      if (['stopped', 'done', 'error'].includes(state.phase)) {
        replySelection = state.phase === 'done' && !live && !chosen?.desktop ? chosen?.selection : undefined
        // A session failure (including expiry or an unverified write) can
        // terminate independently of the WebRTC connection.
        if (live) releaseLive()
        releaseDrive()
        chosen = undefined
        targets.clear()
      }
      if (drive) drive.publish(state)
      else publish(state)
    },
    validate,
    inspectImage: process.platform === 'win32' ? async (jpeg, signal) => {
      const { inspectWindowsImage } = await import('./windows-image')
      check(signal)
      await inspectWindowsImage(jpeg, signal)
    } : undefined,
    plan(request, signal) {
      check(signal)
      if (!catalog || !chosen || chosen.localBrowser) throw new Error('stale')
      return requestStep(catalog, chosen.selection, request, signal)
    }
  }
  const session = new KundiveSession(ports)

  function check(signal: AbortSignal) {
    if (signal.aborted || !current() || ((chosen?.desktop || live || asr) && !listeningAllowed())) throw new Error('stale')
  }
  async function load(signal: AbortSignal) {
    check(signal)
    const settings = await host.load()
    check(signal)
    if (!enabled(settings)) throw new Error('changed')
    return settings
  }
  async function snapshot(settings: AppSettingsV1, signal: AbortSignal) {
    const lease = await host.acquire(settings)
    check(signal)
    const fresh = await readCatalog(lease, signal)
    check(signal)
    return fresh
  }
  async function verifyModel(settings: AppSettingsV1, signal: AbortSignal, selection = selected(settings)) {
    const fresh = await snapshot(settings, signal)
    const model = fresh.models.find(item => sameSelection(item, selection))
    if (!catalog || !sameCatalog(fresh, catalog) || !model || !catalog.models.some(item => sameSelection(item, selection) && item.vision === model.vision)) {
      microphone = undefined
      configChanged()
      throw new Error('changed')
    }
    return model
  }
  // The Live account is independent of the persisted planner and ASR provider.
  async function validateLive(signal: AbortSignal, active?: LiveGrant) {
    if (!listeningAllowed()) throw new Error('stale')
    const settings = await load(signal)
    const fresh = await snapshot(settings, signal)
    const matches = (source: Catalog) => source.liveAccounts.some(item => !active ||
      (item.providerId === active.request.selection.providerId && item.accountId === active.request.selection.accountId &&
        item.model === active.request.selection.model))
    if (!catalog || !sameCatalog(catalog, fresh) || !host.liveKey || !matches(catalog) || !matches(fresh) ||
        (active && active.request.revision !== fresh.revision)) {
      throw new Error('changed')
    }
    if (active) {
      const grant = active.request.drive
      if (grant) {
        systemLanguage(grant.language)
        const planner = fresh.models.find(item => sameSelection(item, grant.selection))
        if (!sameSelection(selected(settings), grant.selection) || !planner ||
          !catalog.models.some(item => sameSelection(item, grant.selection) && item.vision === planner.vision)) throw new Error('changed')
        if (grant.mode === 'operate' && (operationBlock(settings) || await helperBlock(signal))) throw new Error('scope')
      }
      const access = await permissions(signal)
      if (!access.screen || (grant && !access.accessibility) || (grant?.mode === 'operate' && !access.input)) throw new Error('permissions')
    }
    check(signal)
    if (!listeningAllowed()) throw new Error('stale')
    return settings
  }
  async function permissions(signal: AbortSignal, kind?: keyof KundivePermissions) {
    check(signal)
    const actual = await (kind ? native.request('request', { kind }) : native.request('permissions'))
    const hostAccess = await getComputerUsePermissions()
    check(signal)
    return {
      accessibility: actual.accessibility && hostAccess.accessibility === 'granted',
      screen: actual.screen && hostAccess.screenRecording === 'granted', input: actual.input
    }
  }
  async function helperBlock(signal: AbortSignal): Promise<'helper' | undefined> {
    if (process.platform !== 'darwin') return
    check(signal)
    const accepted = await native.canOperate().catch(() => false)
    check(signal)
    if (!accepted) return 'helper'
  }
  async function validate(task: Omit<KundiveTask, 'instruction'>, signal: AbortSignal) {
    const settings = live ? await validateLive(signal, live) : await load(signal)
    if ((!catalog && !chosen?.localBrowser) || (catalog?.revision ?? 0) !== task.revision ||
      !sameSelection(selected(settings), task.selection)) throw new Error('changed')
    if (!chosen || chosen.windowId !== task.windowId || chosen.desktop !== task.desktop ||
      chosen.controls !== task.controls || chosen.image !== task.image || chosen.mode !== task.mode ||
      !sameSelection(chosen.selection, task.selection) || chosen.revision !== task.revision) throw new Error('stale')
    if (live) {
      // validateLive checked both accounts, policy and permissions together.
      if (!live.request.drive || task.windowId !== live.request.windowId || task.desktop || task.image || !task.controls ||
        task.mode !== live.request.drive.mode || !sameSelection(live.request.drive.selection, task.selection)) throw new Error('scope')
      return
    }
    const operate = task.mode === 'operate'
    if (operate && (operationBlock(settings) || await helperBlock(signal))) throw new Error('scope')
    const access = await permissions(signal)
    if ((task.controls && !access.accessibility) || (task.image && !access.screen) || (operate && !access.input)) throw new Error('permissions')
    if (!chosen.localBrowser) {
      const model = await verifyModel(settings, signal, task.selection)
      if (task.image && !model.vision) throw new Error('model')
    }
    check(signal)
  }
  async function speechSettings(settings: AppSettingsV1, refreshOAuth: boolean) {
    const id = settings.agents.kun.speechToText.providerId
    return id && id !== 'custom' ? host.project(settings, [id], { refreshOAuth }) : settings
  }
  async function config(signal: AbortSignal): Promise<KundiveConfig> {
    const settings = await load(signal)
    const selection = selected(settings)
    const platform = process.platform === 'win32' ? 'win32' : 'darwin'
    const [fresh, installed] = await Promise.all([
      snapshot(settings, signal).catch(() => undefined),
      platform === 'win32' ? windowsSpeechLanguages(settings.locale, signal) : undefined
    ])
    check(signal)
    languages = installed
    locale = supportsKundiveHelper() && installed?.length !== 0 ? settings.locale : undefined
    const system = { system: !!locale, ...(installed ? { languages: installed } : {}) }
    const block = operationBlock(settings) ?? await helperBlock(signal)
    const operation = { canOperate: !block, ...(block ? { operationBlock: block } : {}) }
    if (!fresh) {
      // System dictation can still prepare a local draft while Runtime is down.
      // Drop every stale model, recipient, reply and window binding first.
      catalog = undefined
      microphone = undefined
      targets.clear()
      if (session.state.phase === 'done') session.stop()
      return { platform, selection, models: [], catalogUnavailable: true, revision: 0, language: settings.locale,
        speech: { ...system, ready: false, recipient: '' }, ...operation, state: session.state }
    }
    const speech = await speechSettings(settings, false).then(speechInfo).catch(() => ({ ready: false, recipient: '' }))
    check(signal)
    // A previous answer may only be shared back to the same account and catalog.
    if (session.state.phase === 'done' && (!catalog || !sameCatalog(catalog, fresh) ||
      !replySelection || !sameSelection(replySelection, selection))) session.stop()
    catalog = fresh
    microphone = speech.ready && fresh.models.some(item => sameSelection(item, selection)) ? speech.recipient : undefined
    return { platform, selection, revision: fresh.revision, models: fresh.models, liveAccounts: host.liveKey ? fresh.liveAccounts : [],
      speech: { ...speech, ...system }, language: settings.locale,
      ...operation, state: session.state }
  }
  function systemLanguage(preference?: AppLocale) {
    const selected = preference ?? locale
    if (!locale || !selected || (languages && !languages.includes(selected))) throw new Error('unavailable')
    return selected
  }
  function releaseDrive() {
    guard.release()
    if (!drive) return
    clearTimeout(handoffTimeout)
    clearTimeout(driveTimeout)
    drive.dispose()
    asr = undefined
    frames = undefined
    drive = undefined
    driveLanguage = undefined
    dictation.cancel()
  }
  function releaseLive() {
    live?.dispose()
    if (live) overlay?.clear()
    live = undefined
    life.abort()
    life = new AbortController()
  }
  function stop(code?: string) {
    releaseLive()
    audio?.abort()
    audio = undefined
    releaseDrive()
    dictation.cancel()
    busy = false
    session.stop(code)
  }
  async function withLive<T>(id: string, run: (active: LiveGrant) => Promise<T>) {
    const active = live
    if (!active || active.id !== id) throw new Error('stale')
    try {
      const value = await run(active)
      if (active !== live || !listeningAllowed() || !current()) throw new Error('stale')
      return value
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      if (active === live) stop(['unsafe', 'permissions', 'stale', 'changed', 'scope'].includes(code) ? code : 'live-failed')
      throw new Error('unavailable')
    }
  }
  function armBackground() {
    try { guard.arm(stop); return true } catch {
      stop('shortcut')
      return false
    }
  }
  function publishCall(state: KundiveState) {
    if (state.drive?.ready) guard.started()
    publish({ ...state, ...(live && { live: true }), ...(guard.active && { keepListening: true }) })
  }
  async function startLive(value: unknown) {
    const { id, ...request } = liveSchema.parse(value)
    const handle = targets.get(request.windowId)
    if (busy || chosen || audio || dictation.active() || !focused() || !liveList || handle === undefined) throw new Error('busy')
    if (request.keepListening && !armBackground()) throw new Error('shortcut')
    targets.clear()
    overlay?.clear()
    replySelection = undefined
    // There is just one window handle. Never copy Live's image consent to
    // the planner or let a second selection widen the scope to the desktop.
    chosen = request.drive
      ? { selection: request.drive.selection, revision: request.revision, windowId: handle,
          mode: request.drive.mode, controls: true, image: false }
      : { selection: request.selection, revision: request.revision, windowId: handle, mode: 'guide', controls: false, image: true }
    const signal = life.signal
    const active: LiveGrant = new LiveGrant(id, { ...request, windowId: handle }, signal, {
      native, inspectImage: ports.inspectImage,
      validate: () => validateLive(signal, active),
      async credential(settings) {
        const { providerId, accountId } = request.selection
        if (!host.liveKey) throw new Error('unavailable')
        return host.liveKey(settings, providerId, accountId)
      },
      end: code => { if (live === active) stop(code) }
    })
    live = active
    publish({ phase: 'listening', step: 0, live: true })
    await withLive(id, grant => grant.open())
  }
  async function startDrive(value: unknown) {
    const { language, rememberFrames, asrLive, keepListening, wakeWord, ...input } = driveSchema.parse(value)
    const handle = input.desktop ? 0 : liveList ? undefined : targets.get(input.windowId)
    if (busy || chosen || handle === undefined || audio || dictation.active() || !focused()) throw new Error('unavailable')
    if (rememberFrames && !catalog?.models.some(model => sameSelection(model, input.selection) && model.vision)) throw new Error('model')
    const speechLanguage = systemLanguage(language)
    if (keepListening && !armBackground()) throw new Error('shortcut')
    const signal = life.signal
    const destination = { ...input, windowId: handle }
    chosen = destination
    targets.clear()
    frames = rememberFrames ? new FrameReview(destination, {
      ...ports, focused: listeningAllowed, changed: () => drive?.publish(), fail: stop
    }) : undefined
    overlay?.clear()
    if (asrLive) {
      replySelection = undefined
      asr = new AsrLive(speechLanguage, asrLive.speak,
        () => drive === active && current() && listeningAllowed(), () => active.publish())
    }
    const active: KundiveDrive = new KundiveDrive(destination, { session, asr, frames, overlay, wakeWord, publish: publishCall, end: code => {
      if (drive === active) stop(code)
    } })
    drive = active
    driveLanguage = speechLanguage
    // Restarting a suspended microphone must not extend the session limit.
    driveTimeout = setTimeout(() => { if (drive === active) stop('speech-timeout') }, 300_000)
    active.publish()
    await listen(active, destination, signal, speechLanguage)
  }
  async function listen(active: KundiveDrive, destination: NonNullable<typeof chosen>, signal: AbortSignal,
    speechLanguage: AppLocale) {
    try {
      // Validate the displayed grant before opening the mic. Every model step
      // and approval rechecks the same native target and catalog as typed use.
      await validate(destination, signal)
      if (drive !== active) return
      if (!focused()) return stop()
      dictation.begin(0, speechLanguage, event => active.onSpeech(event))
    } catch (error) {
      if (drive !== active) return
      const reason = error instanceof Error ? error.message : ''
      stop(['permissions', 'changed', 'scope', 'stale', 'model'].includes(reason) ? reason : 'unavailable')
    }
  }
  async function exclusive<T>(operation: (signal: AbortSignal) => Promise<T>) {
    if (busy || chosen || audio || dictation.active()) throw new Error('busy')
    busy = true
    const signal = life.signal
    try {
      const result = await operation(signal)
      check(signal)
      return result
    } finally { if (!signal.aborted) busy = false }
  }
  async function speechReady(signal: AbortSignal, refreshOAuth: boolean) {
    if (!microphone || busy || chosen || dictation.active()) throw new Error('unavailable')
    const settings = await load(signal)
    await verifyModel(settings, signal)
    const projected = await speechSettings(settings, refreshOAuth)
    const info = await speechInfo(projected)
    check(signal)
    if (!info.ready || info.recipient !== microphone || busy || chosen || dictation.active()) throw new Error('changed')
    return projected
  }
  return {
    stop,
    focus: dictation.focus,
    blur() {
      if (guard.active && current()) {
        // Keep read-only conversation alive, never a pending or arming approval.
        if (chosen?.mode === 'operate' && ['approval', 'executing'].includes(session.state.phase)) drive?.pause('human')
        return
      }
      if (live || asr) return stop()
      // Only wait for the final OS receipt once the approved launch has been
      // dispatched. Blur before dispatch (including during arm) still cancels.
      if (session.launchingBrowser) {
        // A launch is a terminal hand-off. Stop audio immediately, but allow
        // the one outstanding OS receipt to reach the session.
        releaseDrive()
        return
      }
      // Permission sheets can take focus before the first start. The
      // recognizer still waits for a focused panel to send `start`.
      if (drive && process.platform === 'darwin' && dictation.waitingForAccess()) return
      if (drive && !chosen?.desktop) {
        if (drive.waitingForResume) return
        const active = drive
        if (active.suspend()) {
          dictation.cancel()
          handoffTimeout = setTimeout(() => { if (drive === active) stop() }, 30_000)
          return
        }
        // A write in flight has already ended with an unverified receipt.
        if (!drive) return
      }
      if (drive || chosen?.desktop) return stop()
      audio?.abort()
      dictation.blur()
    },
    cancelAudio() {
      if (live || drive || chosen?.desktop) return stop()
      audio?.abort()
      dictation.cancel()
    },
    dictate(value: unknown) {
      if (drive) throw new Error('busy')
      const input = dictationSchema.parse(value)
      if (input.action === 'cancel') return dictation.cancel(input.id)
      if (input.action !== 'begin') return dictation.finish(input.id)
      if (busy || chosen || audio) throw new Error('unavailable')
      dictation.begin(input.id, systemLanguage(input.language))
    },
    allowAudio: () => current() && (live ? live.allowAudio && focused() : !!microphone && !busy && !chosen && !dictation.active()),
    async authorizeAudio() {
      const signal = life.signal
      if (live) {
        const active = live
        if (!active.allowAudio) return false
        await validateLive(signal, active)
        const granted = await microphoneAccess()
        return granted && active === live && active.allowAudio && focused() && current()
      }
      await speechReady(signal, false)
      check(signal)
      const granted = await microphoneAccess()
      check(signal)
      return granted && !!microphone && !busy && !chosen && !dictation.active()
    },
    config: () => exclusive(config),
    select(value: unknown) {
      const selection = selectionSchema.parse(value)
      if (busy || drive || live) throw new Error('busy')
      stop()
      microphone = undefined
      return exclusive(async signal => {
        const settings = await load(signal)
        await verifyModel(settings, signal, selection)
        check(signal)
        const saved = await host.save(selection, currentSettings => {
          check(signal)
          if (authorityChanged(settings, currentSettings)) throw new Error('changed')
        })
        // Publish only the durable binding, even if the subsequent catalog refresh fails.
        selectionSaved(selected(saved))
        return config(signal)
      })
    },
    permissions(value: unknown) {
      const kind = z.enum(['accessibility', 'input', 'screen', 'setup', 'setup-input', 'live-screen']).optional().parse(value)
      return exclusive(async signal => {
        if (kind === 'live-screen') {
          await validateLive(signal)
          return permissions(signal, 'screen')
        }
        const settings = await load(signal)
        if ((kind === 'input' || kind === 'setup-input') && (operationBlock(settings) || await helperBlock(signal))) throw new Error('scope')
        if (kind === 'setup' || kind === 'setup-input') {
          const model = catalog?.models.find(item => sameSelection(item, selected(settings)))
          if (process.platform !== 'darwin' || !model) throw new Error('scope')
          const access = await permissions(signal)
          // Only navigate to Settings. Native prompts remain explicit user actions.
          const missing = !access.accessibility ? 'accessibility'
            : kind === 'setup-input' && !access.input ? 'input'
            : model.vision && !access.screen ? 'screen' : undefined
          if (missing && focused() && !opened.has(missing)) {
            const panes = { accessibility: 'Privacy_Accessibility', screen: 'Privacy_ScreenCapture', input: 'Privacy_ListenEvent' }
            await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${panes[missing]}`)
            opened.add(missing)
          }
          return access
        }
        if (kind === 'screen' && !(await verifyModel(settings, signal)).vision) throw new Error('scope')
        return permissions(signal, kind)
      })
    },
    windows: (forLive = false) => exclusive(async signal => {
      targets.clear()
      liveList = forLive
      if (forLive) await validateLive(signal)
      else await verifyModel(await load(signal), signal)
      const access = await permissions(signal)
      if (!access.screen && (forLive || !access.accessibility)) throw new Error('permissions')
      const windows = await native.request('windows')
      check(signal)
      if (windows.length > 256 || new Set(windows.map(item => item.id)).size !== windows.length) throw new Error('scope')
      return windows.map(item => {
        const id = ++nextId
        targets.set(id, item.id)
        return { id, app: item.app, title: item.title }
      })
    }),
    start(value: unknown) {
      const task = taskSchema.parse(value)
      if (busy || chosen || audio || dictation.active()) throw new Error('busy')
      // One-shot requests have no historical frame grant or annotation channel.
      if (kundiveIntent(task.instruction).kind !== 'instruction') throw new Error('scope')
      if (task.includePrevious && (!replySelection || !sameSelection(replySelection, task.selection) ||
        session.state.phase !== 'done' || !session.state.message)) throw new Error('stale')
      if (task.desktop && !focused()) throw new Error('unavailable')
      const handle = task.desktop ? 0 : liveList ? undefined : targets.get(task.windowId)
      targets.clear()
      const { desktop, controls, image, mode, revision, selection } = task
      if (handle !== undefined) chosen = { desktop, controls, image, mode, revision, selection, windowId: handle,
        localBrowser: isDesktopBrowserTask(task) }
      return session.start({ ...task, windowId: handle ?? task.windowId })
    },
    startLive,
    liveExchange(value: unknown) {
      const { id, sdp } = liveOffer.parse(value)
      return withLive(id, active => active.exchange(sdp))
    },
    liveFrame(value: unknown) {
      return withLive(z.string().uuid().parse(value), async active => {
        const jpeg = await active.frame()
        // Only the isolated peer pulls frames after the provider is ready.
        // Only the trusted system speech pipe can supply commands. A Live
        // caption can at most hint at a control in a fresh observation.
        if (active.request.drive && !drive) {
          if (live !== active || !chosen || !current() || !focused()) throw new Error('stale')
          const language = systemLanguage(active.request.drive.language)
          const control: KundiveDrive = new KundiveDrive(chosen, {
            session, overlay, wakeWord: active.request.drive.wakeWord, takeMention: () => active.takeMention(),
            publish: state => { if (live === active) publishCall(state) },
            end: code => { if (live === active) stop(code) }
          })
          drive = control
          control.publish()
          dictation.begin(0, language, event => control.onSpeech(event))
        } else if (!drive && active.request.keepListening && !guard.active && live === active && current() && focused()) {
          guard.started()
          publishCall({ phase: 'listening', step: 0 })
        }
        return jpeg
      })
    },
    liveMention(value: unknown) {
      const { id, text } = z.strictObject({ id: z.string().uuid(), text: z.string().min(1).max(320) }).parse(value)
      if (!live || id !== live.id || !drive || !listeningAllowed()) throw new Error('stale')
      live.rememberMention(text)
    },
    canMarkLive: () => !!live && !live.request.drive && focused(),
    liveEnd(value: unknown) {
      const { id, code } = liveEnd.parse(value)
      if (live?.id === id) stop(code)
    },
    startDrive,
    pauseDrive() {
      if (!drive) throw new Error('stale')
      // The call's interrupt button silences an answer without pausing the mic.
      if (asr?.playing) {
        asr.interrupt()
        return drive.publish()
      }
      drive.pause()
    },
    approve(id: unknown) {
      if (((drive || chosen?.desktop) && !focused()) || (drive && !drive.canApprove())) throw new Error('stale')
      return session.approve(z.string().uuid().parse(id))
    },
    resume() {
      if ((drive || chosen?.desktop) && !focused()) throw new Error('stale')
      if (drive?.waitingForResume) {
        if (!chosen || chosen.desktop || !driveLanguage || dictation.active()) throw new Error('stale')
        clearTimeout(handoffTimeout)
        drive.reopen()
        return listen(drive, chosen, life.signal, driveLanguage)
      }
      return drive ? drive.resume() : session.resume()
    },
    async transcribe(value: unknown) {
      const request = audioSchema.parse(value)
      if (live || audio || systemPreferences.getMediaAccessStatus('microphone') !== 'granted') throw new Error('permissions')
      const job = audio = new AbortController()
      try {
        const projected = await speechReady(job.signal, true)
        check(job.signal)
        const result = await transcribe(projected, request, job.signal)
        check(job.signal)
        return result
      } finally { if (audio === job) audio = undefined }
    }
  }
}
