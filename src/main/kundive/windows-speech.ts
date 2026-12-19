import { z } from 'zod'
import { APP_LOCALES, type AppLocale } from '../../shared/app-locales'
import { spawnKundiveHelper } from './helper'

const tag = z.string().regex(/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8}){0,4}$/)
const status = z.strictObject({ supported: z.boolean(), locale: tag, languages: z.array(tag).max(256) })

// A read-only inventory of installed SAPI languages, independent of any audio
// device. A missing helper, corrupt reply or timeout leaves typing usable.
export function windowsSpeechLanguages(locale: AppLocale, signal: AbortSignal): Promise<AppLocale[]> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve([])
    let child: ReturnType<typeof spawnKundiveHelper>
    try { child = spawnKundiveHelper(['--speech-status', locale]) } catch { return resolve([]) }
    let done = false
    let bytes = Buffer.alloc(0)
    const fail = () => finish([])
    const timer = setTimeout(fail, 5000)
    function finish(languages: AppLocale[]) {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', fail)
      child.stdout.destroy()
      child.stdin.destroy()
      if (child.exitCode == null && child.signalCode == null) {
        try { child.kill() } catch { /* already gone */ }
      }
      resolve(languages)
    }
    signal.addEventListener('abort', fail, { once: true })
    child.on('error', fail)
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    child.stdout.on('data', (data: Buffer) => {
      if (done) return
      if (data.length + bytes.length > 16384) return fail()
      bytes = Buffer.concat([bytes, data])
    })
    child.once('close', (code) => {
      if (done || code !== 0) return fail()
      try {
        const report = status.parse(JSON.parse(bytes.toString('utf8')))
        const installed = new Set(report.languages.map(name => name.split('-')[0].toLowerCase()))
        finish(APP_LOCALES.filter(lang => installed.has(lang)))
      } catch { fail() }
    })
  })
}
