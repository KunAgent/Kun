import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { extract } from 'tar-stream'
import { app, type BrowserWindow } from 'electron'
import type { AppSettingsV1 } from '../../shared/app-settings'
import { confirmWorkbenchAction, settingsDialogDefaults } from '../workbench-confirmation'
import { runSculta, SCULTA_FILES, ScultaError, verifiedScultaFiles } from '../../../kun/src/services/sculta-cli'
import {
  checkScultaSource, SCULTA_VERSION, type ScultaFormat, type ScultaInstallResult, type ScultaPreview
} from '../../shared/design-sculta'
import { validDesignModel } from './design-model-format'

const url = `https://registry.npmjs.org/sculta-3d/-/sculta-3d-${SCULTA_VERSION}.tgz`
const integrity = 'QuvuW8Z+AlBqlOD8rddVxZjy3GFMITf47fQ+IgewdsFTyPe9thbUoghfjLDkWwLWrbvWcmRPGRY2SMWBI1BALQ=='
const installPath = () => join(app.getPath('userData'), 'toolchains', 'sculta', SCULTA_VERSION)

// Pinned official distribution; never run a package manager, lifecycle hook,
// workspace executable or a downloaded installer. Only extract fixed filenames.
export async function installScultaArchive(directory: string, fetcher = fetch): Promise<void> {
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) })
  if (!response.ok || !response.body) throw new Error('Sculta download failed.')
  const archive = Buffer.alloc(1_338_864)
  let used = 0
  const reader = response.body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (used + value.length > archive.length) throw new Error('Oversized Sculta archive.')
      archive.set(value, used)
      used += value.length
    }
  } finally { await reader.cancel().catch(() => undefined) }
  if (used !== archive.length || createHash('sha512').update(archive).digest('base64') !== integrity) {
    throw new Error('Invalid Sculta download checksum.')
  }
  const parent = dirname(directory)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  if (!(await lstat(parent)).isDirectory()) throw new Error('Invalid Sculta directory.')
  const staging = await mkdtemp(join(parent, '.install-'))
  try {
    const unpack = extract()
    const files = new Map(Object.entries({ ...SCULTA_FILES, LICENSE: 35149, 'README.md': 30026 }))
    unpack.on('entry', (header, stream, next) => {
      const name = header.name.slice('package/'.length)
      if (!header.name.startsWith('package/') || !files.has(name)) {
        stream.on('end', next)
        stream.resume()
        return
      }
      if (header.type !== 'file' || header.size !== files.get(name)) return next(new Error('Unexpected Sculta archive entry.'))
      files.delete(name)
      const chunks: Buffer[] = []
      stream.on('data', chunk => {
        if (Buffer.isBuffer(chunk)) chunks.push(chunk)
        else unpack.destroy(new Error('Invalid Sculta archive data.'))
      })
      stream.on('end', () => {
        const target = join(staging, name)
        void mkdir(dirname(target), { recursive: true, mode: 0o700 })
          .then(() => writeFile(target, Buffer.concat(chunks), { flag: 'wx', mode: 0o600 }))
          .then(() => next(), next)
      })
    })
    await pipeline(Readable.from([archive]), createGunzip(), unpack)
    if (files.size) throw new Error('Incomplete Sculta installation.')
    await verifiedScultaFiles(staging)
    // A repair preserves the old directory rather than recursively deleting it.
    const original = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (original && !original.isDirectory()) throw new Error('Invalid existing Sculta directory.')
    const backup = `${staging}.previous`
    if (original) await rename(directory, backup)
    try { await rename(staging, directory) } catch (error) {
      if (original) await rename(backup, directory)
      throw error
    }
  } finally { await rm(staging, { recursive: true, force: true }) }
}

let installing: Promise<void> | undefined
export async function enableSculta(
  parent: BrowserWindow, current: () => boolean, settings: Pick<AppSettingsV1, 'locale' | 'theme'>
): Promise<ScultaInstallResult> {
  const defaults = settingsDialogDefaults(settings)
  const zh = defaults.language === 'zh'
  const approved = await confirmWorkbenchAction(parent, {
    ...defaults,
    kind: 'package',
    title: zh ? '下载并启用 Sculta？' : 'Download and enable Sculta?',
    subtitle: zh ? '打开参数化画板时会在本机运行，不会上传模型。' : 'Parametric boards run locally when opened. No models are uploaded.',
    bodyLabel: `Sculta · ${SCULTA_VERSION}`,
    facts: [
      { label: zh ? '来源' : 'Source', value: zh ? 'npm 官方仓库 · sculta-3d' : 'npm registry · sculta-3d' },
      { label: zh ? '下载内容' : 'Download', value: zh ? '独立命令行工具，约 1.3 MB' : 'Standalone CLI, about 1.3 MB' },
      { label: zh ? '许可证' : 'License', value: 'GPL-3.0-or-later' }
    ],
    detailsLabel: zh ? '查看来源与校验信息' : 'Source and checksum',
    details: `https://github.com/wrong-nebula/sculta/tree/v${SCULTA_VERSION}\n${url}\nSHA-512: ${integrity}`,
    confirmLabel: zh ? '下载并启用' : 'Download and enable'
  }, current)
  if (!approved) return { ok: false, canceled: true }
  try {
    installing ??= installScultaArchive(installPath()).finally(() => { installing = undefined })
    await installing
    return { ok: true }
  } catch {
    return { ok: false, message: zh ? 'Sculta 下载或校验失败。请检查网络和磁盘后重试。' : 'Sculta download or verification failed. Check the network and disk and retry.' }
  }
}

export async function buildSculta(source: string, format: Exclude<ScultaFormat, 'sculta'> = 'glb'): Promise<ScultaPreview> {
  try { checkScultaSource(source) } catch (error) {
    return { ok: false, code: 'invalid', message: (error as Error).message }
  }
  try {
    const { bytes, report } = await runSculta(installPath(), source, format)
    if (format === 'glb' && !validDesignModel(Buffer.from(bytes), 'glb')) throw new Error('Invalid GLB.')
    return { ok: true, bytes, report }
  } catch (error) {
    return error instanceof ScultaError ? { ok: false, code: error.code, message: error.message }
      : { ok: false, code: 'failed', message: 'Unable to build the local Sculta model.' }
  }
}
