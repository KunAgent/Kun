import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { freemem, totalmem } from 'node:os'
import { promisify } from 'node:util'

const exec = promisify(execFile)

// Only the head of the verification queue samples. No idle polling. macOS
// aggressively caches files, so low free pages alone are not pressure.
export async function verificationMemoryPressure(signal: AbortSignal): Promise<boolean> {
  try {
    if (process.platform === 'darwin') {
      const { stdout } = await exec('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], {
        signal, env: { LC_ALL: 'C' }, timeout: 1500, maxBuffer: 1024
      })
      return ['2', '4'].includes(stdout.trim()) // VM warning / critical
    }
    let available: number
    if (process.platform === 'linux') {
      const info = await readFile('/proc/meminfo', { encoding: 'utf8', signal })
      available = Number(/^MemAvailable:\s+(\d+) kB/m.exec(info)?.[1]) * 1024
    } else if (process.platform === 'win32') {
      available = freemem()
    } else return false
    return available < Math.min(totalmem() * 0.08, 1536 * 1024 ** 2)
  } catch {
    // A missing/denied OS probe must not disable verification. The caller
    // rechecks cancellation before launch and still enforces the single slot.
    return false
  }
}
