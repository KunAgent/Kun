// Real File Store -> offline candidate -> actual TS codecs. No installed runtime or profile.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { pages: { type: 'boolean' }, stress: { type: 'boolean' } } })
if (!values.pages && values.stress) throw new Error('--stress requires --pages')
if (values.pages && process.platform === 'win32') throw new Error('This offline fixture needs Unix domain sockets')
const example = values.pages ? 'pages' : 'contract'
const entryPoint = values.pages ? 'storage-pages' : 'storage-fixture'
const root = fileURLToPath(new URL('../../', import.meta.url))
const crate = join(root, 'native/service-manager/storage')
const cache = join(root, 'kun/.cache')
await mkdir(cache, { recursive: true })
const buildDir = await mkdtemp(join(cache, 'contract-'))
const dir = await mkdtemp(join(tmpdir(), 'kun-offline-'))
try {
  const outfile = join(buildDir, 'fixture.mjs')
  await build({ absWorkingDir: root, entryPoints: [`scripts/benchmarks/${entryPoint}.mjs`],
    platform: 'node', target: 'node22', format: 'esm', bundle: true, packages: 'external', outfile })
  const cargo = execFileSync('cargo', ['build', '--offline', '--locked', '--example', example,
    ...(values.pages ? ['--release'] : []), '--message-format=json'],
    { cwd: crate, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  const binary = cargo.trim().split('\n').map(line => JSON.parse(line)).find(row =>
    row.reason === 'compiler-artifact' && row.target.name === example && row.executable)?.executable
  if (!binary) throw new Error('missing storage fixture binary')
  execFileSync(process.execPath, [outfile, binary, values.stress ? 'stress' : 'smoke'], {
    cwd: dir, stdio: 'inherit', timeout: values.pages ? 540_000 : 90_000,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      HOME: dir, USERPROFILE: dir, TMPDIR: dir, TMP: dir, TEMP: dir } })
} finally {
  await Promise.all([dir, buildDir].map(path => rm(path, { recursive: true, force: true })))
}
