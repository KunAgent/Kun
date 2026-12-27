import { systemPreferences } from 'electron'
import { z } from 'zod'
import type { AppLocale } from '../../shared/app-locales'
import type { DictationEvent } from '../../shared/kundive'
import { spawnKundiveHelper } from './helper'

const text = z.string().max(4000)
const segment = z.int().positive()
const driveMessages = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('speaking'), segment }),
  z.strictObject({ type: z.literal('partial'), segment, text }),
  z.strictObject({ type: z.literal('segment'), segment, text })
])
export type DriveSpeechEvent = z.infer<typeof driveMessages> | { type: 'ready' } |
  { type: 'error'; code: Failure | 'timeout' }
const incoming = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('authorized') }),
  z.strictObject({ type: z.literal('ready') }),
  z.strictObject({ type: z.literal('level'), level: z.number().min(0).max(1) }),
  z.strictObject({ type: z.literal('partial'), text }),
  z.strictObject({ type: z.literal('final'), text }),
  z.strictObject({ type: z.literal('error'), code: z.enum(['microphone', 'permission', 'unavailable', 'empty', 'failed', 'too-long', 'timeout']) })
])
type Failure = Extract<DictationEvent, { type: 'error' }>['code']

// Windows applies its desktop microphone setting to Win32 programs. Only
// macOS exposes Electron's request dialog for an undetermined permission.
export function microphoneAccess(): boolean | Promise<boolean> {
  const status = systemPreferences.getMediaAccessStatus('microphone')
  if (process.platform === 'darwin' && status === 'not-determined') return systemPreferences.askForMediaAccess('microphone')
  return status === 'granted'
}

// A fresh, speech-only process for one utterance or one explicit Drive session. It cannot issue AX commands,
// does not inherit model credentials and never sends audio over either bridge.
export function createDictation(focused: () => boolean, publish: (event: DictationEvent) => void) {
  type Job = {
    id: number
    phase: 'microphone' | 'speech' | 'authorized' | 'starting' | 'recording' | 'finishing'
    child?: ReturnType<typeof spawnKundiveHelper>
    timer?: ReturnType<typeof setTimeout>
    meter?: ReturnType<typeof setTimeout>
    drive?: (event: DriveSpeechEvent) => void
  }
  let current: Job | undefined

  function end(job: Job, result: DictationEvent | { type: 'error'; code: 'timeout' }) {
    if (current !== job) return
    current = undefined // Release before notifying the panel, which may immediately submit.
    clearTimeout(job.timer)
    clearTimeout(job.meter)
    const child = job.child
    if (child) {
      child.stdin.destroy()
      child.stdout.destroy()
      if (child.exitCode == null && child.signalCode == null) {
        try { child.kill() } catch { /* EOF also stops this child */ }
      }
    }
    if (job.drive) {
      if (result.type === 'error') job.drive({ type: 'error', code: result.code })
    } else if ('id' in result) publish(result)
    else publish({ id: job.id, type: 'error', code: 'unavailable' })
  }
  function fail(job: Job, code: Failure = 'failed') {
    end(job, { id: job.id, type: 'error', code })
  }
  function timeout(job: Job, ms: number) {
    clearTimeout(job.timer)
    job.timer = setTimeout(() => fail(job, 'unavailable'), ms)
  }
  function write(job: Job, command: 'start' | 'finish') {
    try { job.child!.stdin.write(command + '\n', error => { if (error) fail(job) }) }
    catch { fail(job) }
  }
  function focus() {
    const job = current
    if (!job || job.phase !== 'authorized' || !focused()) return
    job.phase = 'starting'
    timeout(job, 10_000)
    write(job, 'start')
  }
  function receive(job: Job, data: unknown) {
    const { id, phase } = job
    if (job.drive && phase === 'recording' && data && typeof data === 'object' && 'segment' in data) {
      if (!focused()) return fail(job, 'cancelled')
      return job.drive(driveMessages.parse(data))
    }
    const event = incoming.parse(data)
    if (event.type === 'error') return event.code === 'timeout'
      ? end(job, { type: 'error', code: 'timeout' }) : fail(job, event.code)
    if (event.type === 'authorized' && phase === 'speech') {
      // macOS may temporarily focus the TCC sheet. No audio until Kun regains focus.
      job.phase = 'authorized'
      timeout(job, 4500)
      return focus()
    }
    if (!focused()) return fail(job, 'cancelled')
    if (event.type === 'ready' && phase === 'starting') {
      job.phase = 'recording'
      if (job.drive) {
        clearTimeout(job.timer)
        job.timer = setTimeout(() => end(job, { type: 'error', code: 'timeout' }), 305_000)
        // Even silence generates meter frames. If native audio stalls, cancel
        // desktop work rather than leaving voice interruption unavailable.
        job.meter = setTimeout(() => fail(job, 'unavailable'), 5000)
        return job.drive(event)
      }
      timeout(job, 65_000)
      return publish({ id, ...event })
    }
    if (phase !== 'recording' && phase !== 'finishing') return fail(job)
    if (job.drive) {
      if (event.type === 'level') job.meter?.refresh()
      else fail(job)
      return
    }
    if (event.type === 'final') {
      if (!event.text.trim()) return fail(job, 'empty')
      return end(job, { id, ...event, finished: phase === 'finishing' })
    }
    if (event.type === 'level' || event.type === 'partial') return publish({ id, ...event })
    fail(job)
  }
  async function authorize(job: Job, locale: AppLocale) {
    const permission = microphoneAccess()
    const granted = typeof permission === 'boolean' ? permission : await permission
    if (job !== current) return
    if (!granted) return fail(job, 'microphone')
    job.phase = 'speech'
    timeout(job, 65_000)
    const child = job.child = spawnKundiveHelper([job.drive ? '--drive' : '--dictate', locale])
    const lost = () => fail(job, 'unavailable')
    child.on('error', lost)
    // 'exit' may precede the final stdout bytes. 'close' follows delivery.
    child.once('close', lost)
    child.stdin.on('error', lost)
    child.stdout.on('error', lost)
    child.stdout.once('end', lost)
    const buffer = Buffer.alloc(32 * 1024)
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let used = 0
    child.stdout.on('data', (chunk: Buffer) => {
      try {
        for (let i = 0; current === job && i < chunk.length;) {
          const newline = chunk.indexOf(10, i)
          const stop = newline === -1 ? chunk.length : newline
          if (used + stop - i > buffer.length) return fail(job)
          used += chunk.copy(buffer, used, i, stop)
          if (newline === -1) return
          receive(job, JSON.parse(decoder.decode(buffer.subarray(0, used))))
          buffer.fill(0, 0, used)
          used = 0
          i = newline + 1
        }
      } catch { fail(job) } // Never expose transcript bytes, OS messages or paths as errors.
    })
  }

  return {
    active: () => !!current,
    // These phases are strictly before the focused start handshake. No audio
    // is captured while a macOS microphone or speech permission sheet is up.
    waitingForAccess: () => !!current && ['microphone', 'speech', 'authorized'].includes(current.phase),
    begin(id: number, locale: AppLocale, drive?: (event: DriveSpeechEvent) => void) {
      if (current || !focused()) throw new Error('unavailable')
      const job: Job = { id, phase: 'microphone', drive }
      current = job
      timeout(job, 65_000)
      void authorize(job, locale).catch(() => fail(job, 'unavailable'))
    },
    finish(id: number) {
      if (!current || current.drive || current.id !== id || current.phase !== 'recording') throw new Error('stale')
      if (!focused()) return fail(current, 'cancelled')
      current.phase = 'finishing'
      timeout(current, 8000)
      write(current, 'finish')
    },
    cancel(id?: number) {
      if (current && (id === undefined || id === current.id)) fail(current, 'cancelled')
    },
    blur() {
      if (current && ['starting', 'recording', 'finishing'].includes(current.phase)) fail(current, 'cancelled')
    },
    focus
  }
}
