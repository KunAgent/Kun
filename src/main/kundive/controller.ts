import { app, shell, systemPreferences } from 'electron'
import { z } from 'zod'
import type { AppSettingsV1 } from '../../shared/app-settings'
import { APP_LOCALES, type AppLocale } from '../../shared/app-locales'
import type { DictationEvent, KundiveConfig, KundivePermissions, KundiveSelection, KundiveState, KundiveTask } from '../../shared/kundive'
import { getComputerUsePermissions } from '../services/computer-use-permissions'
import { authorityChanged, enabled, type KundiveHost } from './host'
import { createDictation, microphoneAccess } from './dictation'
import { KundiveDrive } from './drive'
import { supportsKundiveHelper } from './helper'
import { createKundiveNative } from './native'
import { readCatalog, requestStep, sameCatalog, sameSelection, selectionSchema, type Catalog } from './runtime'
import { KundiveSession } from './session'
import { audioSchema, speechInfo, transcribe } from './speech'
import { windowsSpeechLanguages } from './windows-speech'

declare const __KUNDIVE_M3_ACCEPTED__: boolean
declare const __KUNDIVE_WINDOWS_ACCEPTED__: boolean
function canOperate(settings: AppSettingsV1) {
  const kun = settings.agents.kun
  const accepted = process.platform === 'win32'
    ? typeof __KUNDIVE_WINDOWS_ACCEPTED__ !== 'undefined' && __KUNDIVE_WINDOWS_ACCEPTED__ === true
    : process.platform === 'darwin' && typeof __KUNDIVE_M3_ACCEPTED__ !== 'undefined' && __KUNDIVE_M3_ACCEPTED__ === true
  return accepted && app.isPackaged &&
    kun.sandboxMode === 'danger-full-access' && ['always', 'on-request', 'untrusted', 'auto'].includes(kun.approvalPolicy)
}

const destinationSchema = z.strictObject({
  windowId: z.int().positive(), mode: z.enum(['guide', 'rehearse', 'operate']),
  controls: z.boolean(), image: z.boolean(), selection: selectionSchema, revision: z.int().nonnegative()
})
const validScope = (task: z.infer<typeof destinationSchema>) =>
  (task.controls || task.image) && (task.mode !== 'operate' || task.controls)
const taskSchema = destinationSchema.extend({
  instruction: z.string().trim().min(1).max(4000), includePrevious: z.literal(true).optional()
}).refine(task => validScope(task) && (task.mode !== 'operate' || !task.includePrevious))
const driveSchema = destinationSchema.extend({ language: z.enum(APP_LOCALES).optional() }).refine(validScope)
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
  focused: () => boolean, onDictation: (event: DictationEvent) => void) {
  const opened = new Set<keyof KundivePermissions>()
  let life = new AbortController()
  const dictation = createDictation(() => current() && focused(), onDictation)
  let locale: AppLocale | undefined
  let languages: AppLocale[] | undefined
  let catalog: Catalog | undefined
  let microphone: string | undefined
  let audio: AbortController | undefined
  let busy = false
  let nextId = 0
  // Never reuse a helper handle after stop/restart, even if its next list starts at 1 again.
  const targets = new Map<number, number>()
  let chosen: number | undefined
  let drive: KundiveDrive | undefined
  const native = createKundiveNative(event => {
    if (event !== 'takeover') targets.clear()
    session.onNativeEvent(event)
    if (event === 'takeover') drive?.pause('human')
    else if (drive) stop(event === 'lost' ? 'stale' : undefined)
  })
  const session = new KundiveSession({
    native, publish(state) {
      if (['stopped', 'done', 'error'].includes(state.phase)) {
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
      if (!catalog || !chosen) throw new Error('stale')
      return requestStep(catalog, selectedForRun!, request, signal)
    }
  })
  let selectedForRun: KundiveSelection | undefined

  function check(signal: AbortSignal) {
    if (signal.aborted || !current()) throw new Error('stale')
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
  async function validate(task: Omit<KundiveTask, 'instruction'>, signal: AbortSignal) {
    const settings = await load(signal)
    if (!catalog || catalog.revision !== task.revision || !sameSelection(selected(settings), task.selection)) throw new Error('changed')
    if (!chosen || chosen !== task.windowId) throw new Error('stale')
    const operate = task.mode === 'operate'
    if (operate && !canOperate(settings)) throw new Error('scope')
    const access = await permissions(signal)
    if ((task.controls && !access.accessibility) || (task.image && !access.screen) || (operate && !access.input)) throw new Error('permissions')
    const model = await verifyModel(settings, signal, task.selection)
    if (task.image && !model.vision) throw new Error('model')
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
    if (!fresh) {
      // System dictation can still prepare a local draft while Runtime is down.
      // Drop every stale model, recipient, reply and window binding first.
      catalog = undefined
      microphone = undefined
      targets.clear()
      if (session.state.phase === 'done') session.stop()
      return { platform, selection, models: [], catalogUnavailable: true, revision: 0, language: settings.locale,
        speech: { ...system, ready: false, recipient: '' }, canOperate: false, state: session.state }
    }
    const speech = await speechSettings(settings, false).then(speechInfo).catch(() => ({ ready: false, recipient: '' }))
    check(signal)
    // A previous answer may only be shared back to the same account and catalog.
    if (session.state.phase === 'done' && (!catalog || !sameCatalog(catalog, fresh) ||
      !selectedForRun || !sameSelection(selectedForRun, selection))) session.stop()
    catalog = fresh
    microphone = speech.ready && fresh.models.some(item => sameSelection(item, selection)) ? speech.recipient : undefined
    return { platform, selection, revision: fresh.revision, models: fresh.models, speech: { ...speech, ...system }, language: settings.locale,
      canOperate: canOperate(settings), state: session.state }
  }
  function systemLanguage(preference?: AppLocale) {
    const selected = preference ?? locale
    if (!locale || !selected || (languages && !languages.includes(selected))) throw new Error('unavailable')
    return selected
  }
  function releaseDrive() {
    if (!drive) return
    drive.dispose()
    drive = undefined
    dictation.cancel()
  }
  function stop(code?: string) {
    life.abort()
    life = new AbortController()
    audio?.abort()
    audio = undefined
    releaseDrive()
    dictation.cancel()
    busy = false
    session.stop(code)
  }
  async function startDrive(value: unknown) {
    const { language, ...input } = driveSchema.parse(value)
    const handle = targets.get(input.windowId)
    if (busy || chosen || !handle || audio || dictation.active() || !focused()) throw new Error('unavailable')
    const speechLanguage = systemLanguage(language)
    const signal = life.signal
    const destination = { ...input, windowId: handle }
    selectedForRun = input.selection
    chosen = handle
    targets.clear()
    const active = new KundiveDrive(destination, { session, publish, end: code => {
      if (drive === active) stop(code)
    } })
    drive = active
    active.publish()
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
    blur() { audio?.abort(); dictation.blur() },
    cancelAudio() {
      if (drive) return stop()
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
    allowAudio: () => !!microphone && !busy && !chosen && !dictation.active() && current(),
    async authorizeAudio() {
      const signal = life.signal
      await speechReady(signal, false)
      check(signal)
      const granted = await microphoneAccess()
      check(signal)
      return granted && !!microphone && !busy && !chosen && !dictation.active()
    },
    config: () => exclusive(config),
    select(value: unknown) {
      const selection = selectionSchema.parse(value)
      if (busy || drive) throw new Error('busy')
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
      const kind = z.enum(['accessibility', 'input', 'screen', 'setup', 'setup-input']).optional().parse(value)
      return exclusive(async signal => {
        const settings = await load(signal)
        if ((kind === 'input' || kind === 'setup-input') && !canOperate(settings)) throw new Error('scope')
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
    windows: () => exclusive(async signal => {
      targets.clear()
      await verifyModel(await load(signal), signal)
      const access = await permissions(signal)
      if (!access.accessibility && !access.screen) throw new Error('permissions')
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
      if (task.includePrevious && (!selectedForRun || !sameSelection(selectedForRun, task.selection) ||
        session.state.phase !== 'done' || !session.state.message)) throw new Error('stale')
      chosen = targets.get(task.windowId)
      targets.clear()
      selectedForRun = task.selection
      return session.start({ ...task, windowId: chosen ?? task.windowId })
    },
    startDrive,
    pauseDrive() {
      if (!drive) throw new Error('stale')
      drive.pause()
    },
    approve(id: unknown) {
      if (drive && (!focused() || !drive.canApprove())) throw new Error('stale')
      return session.approve(z.string().uuid().parse(id))
    },
    resume() {
      if (!drive) return session.resume()
      if (!focused()) throw new Error('stale')
      return drive.resume()
    },
    async transcribe(value: unknown) {
      const request = audioSchema.parse(value)
      if (audio || systemPreferences.getMediaAccessStatus('microphone') !== 'granted') throw new Error('permissions')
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
