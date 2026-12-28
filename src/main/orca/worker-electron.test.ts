import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { it, expect } from 'vitest'

// Opt in on a machine with a desktop. Exercise the actual utility process and a
// minified main in ASAR, without starting Kun, using its profile or running plugins.
it.runIf(process.env.KUN_ORCA_ELECTRON_TEST === '1')('runs an mts fixture from an ASAR-backed main', async () => {
  const require = createRequire(import.meta.url)
  const electron: string = require('electron')
  const { createPackage } = require('@electron/asar')
  const dir = await mkdtemp(join(tmpdir(), 'orca-app-'))
  try {
    const app = join(dir, 'app')
    const archive = join(dir, 'app.asar')
    await mkdir(app)
    await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'orca-worker-test', main: 'index.mjs' }))
    await writeFile(join(dir, 'sample.mts'), `
      export default function activate(api: any) {
        enum Flag { Enabled = 7 }
        api.commands.register('probe', () => ({ flag: Flag.Enabled, type: process.type,
          secret: process.env.ORCA_PARENT_ONLY, pid: process.pid }))
      }
    `)
    await build({
      platform: 'node', format: 'esm', bundle: true, minify: true, external: ['electron'],
      outfile: join(app, 'index.mjs'), stdin: { resolveDir: process.cwd(), contents: `
        import { app } from 'electron'
        import { startOrcaWorker } from './src/main/orca/worker'
        import { dirname } from 'node:path'
        app.dock?.hide()
        app.whenReady().then(async () => {
          const root = dirname(app.getAppPath())
          const worker = await startOrcaWorker({ root, id: 'fixture', main: 'sample.mts',
            request: async () => null, onExit: error => { if (error) console.error(error) } })
          const result = await worker.command('probe')
          await worker.stop()
          if (result.pid === process.pid || result.flag !== 7 || result.secret || result.type !== 'utility')
            throw Error(JSON.stringify(result))
          console.log('ORCA_UTILITY_OK')
          app.exit(0)
        }).catch(error => { console.error(error); app.exit(1) })
      ` }
    })
    await createPackage(app, archive)
    const env: NodeJS.ProcessEnv = { ...process.env, ORCA_PARENT_ONLY: 'marker' }
    delete env.ELECTRON_RUN_AS_NODE
    const { stdout } = await promisify(execFile)(electron, [archive, '--user-data-dir=' + join(dir, 'profile')], {
      env, timeout: 24000, killSignal: 'SIGKILL'
    })
    expect(stdout).toContain('ORCA_UTILITY_OK')
  } finally { await rm(dir, { recursive: true, force: true }) }
}, 30000)
