// Run each workload in a fresh Node process; never import an installed runtime,
// connect to a live Manager, or put synthetic histories in a real profile.
import { build } from 'esbuild'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { stress: { type: 'boolean' }, runs: { type: 'string', default: '1' } } })
const runs = Number(values.runs)
if (!Number.isInteger(runs) || runs < 1 || runs > 20) throw new Error('--runs must be an integer from 1 to 20')
const root = fileURLToPath(new URL('../../', import.meta.url))
const cache = join(root, 'kun', '.cache')
await mkdir(cache, { recursive: true })
const buildDir = await mkdtemp(join(cache, 'stability-'))
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
let revision = null
try { revision = git('rev-parse', 'HEAD') } catch { /* also support extracted source archives */ }
const report = {
  version: 1, revision, node: process.version, platform: process.platform, arch: process.arch,
  stress: Boolean(values.stress), startedAt: new Date().toISOString(), samples: []
}
try {
  const outfile = join(buildDir, 'workload.mjs')
  const bundle = await build({
    absWorkingDir: root, entryPoints: ['scripts/benchmarks/stability-workload.mjs'],
    platform: 'node', target: 'node22', format: 'esm', bundle: true, packages: 'external',
    outfile, write: false
  })
  const bytes = bundle.outputFiles[0].contents
  report.bundleSha256 = createHash('sha256').update(bytes).digest('hex')
  await writeFile(outfile, bytes, { flag: 'wx' })
  for (let run = 1; run <= runs; run++) {
    for (const name of ['history', 'leases', 'mcp', 'shell']) {
      const dir = await mkdtemp(join(tmpdir(), 'kun-stability-'))
      try {
        const child = spawnSync(process.execPath, [outfile, name, values.stress ? 'stress' : 'smoke'], {
          cwd: dir, timeout: 120_000, encoding: 'utf8', windowsHide: true,
          env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
            HOME: dir, USERPROFILE: dir, TMPDIR: dir, TMP: dir, TEMP: dir }
        })
        let result
        try { result = JSON.parse(child.stdout) } catch { /* crash or timeout */ }
        const ok = child.status === 0 && result?.ok === true
        report.samples.push({ run, name, ...result, ok, exitCode: child.status, signal: child.signal,
          ...(!ok && { error: child.error?.code ?? result?.error ?? 'worker_failed' }) })
        if (!ok) process.stderr.write(`${name} failed: ${(child.stderr || child.error || '').toString().slice(-1500)}\n`)
      } finally { await rm(dir, { recursive: true, force: true }) }
    }
  }
  report.failures = report.samples.filter(s => !s.ok).length
  console.log(JSON.stringify(report, null, 2))
  if (report.failures) process.exitCode = 1
} finally { await rm(buildDir, { recursive: true, force: true }) }
