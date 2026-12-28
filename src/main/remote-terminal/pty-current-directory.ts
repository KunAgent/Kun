import { execFile } from 'node:child_process'
import { readlink } from 'node:fs/promises'
import { promisify } from 'node:util'
import { isAbsoluteTerminalCwd } from '@kun/remote-protocol'

const run = promisify(execFile)

/** Query only the owned PTY leader. Never derive a path from prompts, OSC or PWD. */
export async function ptyCurrentDirectory(pid: number): Promise<string | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 1) return undefined
  try {
    let path: string
    if (process.platform === 'linux') {
      path = await readlink(`/proc/${pid}/cwd`)
      if (path.endsWith(' (deleted)')) return undefined
    } else if (process.platform === 'darwin') {
      const { stdout } = await run('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-d', 'cwd', '-Fn0'], {
        timeout: 1_000, maxBuffer: 16_384, encoding: 'utf8'
      })
      // NUL-delimited fields, with a newline between process and file records.
      const prefix = `p${pid}\0\nfcwd\0n`
      if (!stdout.startsWith(prefix) || !stdout.endsWith('\0\n')) return undefined
      path = stdout.slice(prefix.length, -2)
    } else return undefined
    if (!path.startsWith('/') || /[\p{Cc}\uFFFD]/u.test(path) || !isAbsoluteTerminalCwd(path)) return undefined
    return path
  } catch {
    // The shell may have exited, or process inspection may be unavailable.
    return undefined
  }
}
