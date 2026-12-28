import { constants } from 'node:fs'
import { access, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { BlenderStatus } from '../../shared/design-blender'

export type BlenderInstallation = NonNullable<BlenderStatus> & { binary: string }

async function subdirs(root: string, pattern: RegExp): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  return entries.filter(entry => entry.isDirectory() && pattern.test(entry.name)).map(entry => entry.name)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).slice(0, 16)
}

// Never look up a command on PATH (which can include the project). Only the
// host environment may explicitly opt into a portable installation.
async function candidates(): Promise<string[]> {
  if (process.platform === 'darwin') {
    const bundles = await subdirs('/Applications', /^(Blender|Bforartists)(?:[ -][\d.]+(?: LTS)?)?\.app$/i)
    return bundles.map(bundle => join('/Applications', bundle, 'Contents', 'MacOS', /^blender/i.test(bundle) ? 'Blender' : 'Bforartists'))
  }
  if (process.platform === 'win32') {
    const root = process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files'
    if (!/^[A-Za-z]:\\/.test(root)) return []
    const foundation = join(root, 'Blender Foundation')
    return [
      ...(await subdirs(foundation, /^Blender [\d.]+(?: LTS)?$/i)).map(folder => join(foundation, folder, 'blender.exe')),
      ...(await subdirs(root, /^Bforartists(?: [\d.]+)?$/i)).map(folder => join(root, folder, 'bforartists.exe'))
    ]
  }
  if (process.platform !== 'linux') return []
  const folders = await subdirs('/opt', /^(?:blender|bforartists)(?:-[\d.]+(?:-linux-[A-Za-z0-9_]+)?)?$/i)
  return ['blender', 'bforartists'].flatMap(name => [
    `/usr/bin/${name}`, `/usr/local/bin/${name}`,
    ...folders.filter(folder => folder.toLowerCase().startsWith(name)).map(folder => join('/opt', folder, name))
  ])
}

/** Inspect package metadata without launching an application on ordinary chat turns. */
export async function inspectBlenderInstallation(path: string, explicit = false): Promise<BlenderInstallation | null> {
  if (!isAbsolute(path) || /^(?:\\\\|\/\/)/.test(path) || !/^(blender|bforartists)(?:\.exe)?$/i.test(basename(path))) return null
  try {
    const binary = await realpath(path)
    const dir = dirname(binary)
    const info = await stat(binary)
    if (!info.isFile() || !/^(blender|bforartists)(?:\.exe)?$/i.test(basename(binary))) return null
    if (!explicit && (resolve(path) !== binary || (process.platform === 'linux' && (info.uid !== 0 || (info.mode & 0o022))))) return null
    await access(binary, constants.X_OK)
    const engine = /^blender/i.test(basename(binary)) ? 'Blender' : 'Bforartists'
    const resources = process.platform === 'darwin' ? join(dir, '..', 'Resources')
      : process.platform === 'linux' && basename(dir) === 'bin' ? join(dir, '..', 'share', engine.toLowerCase()) : dir
    for (const version of await subdirs(resources, /^\d{1,2}\.\d{1,2}$/)) {
      const [major, minor] = version.split('.').map(Number)
      if (major < 4 || (major === 4 && minor < 2)) continue
      const bpy = join(resources, version, 'scripts', 'modules', 'bpy', '__init__.py')
      const canonical = await realpath(bpy).catch(() => '')
      if (!canonical || relative(resources, canonical).startsWith(`..${sep}`) || !(await stat(canonical)).isFile()) continue
      return { binary, engine, version }
    }
  } catch { /* Missing, incomplete or inaccessible installation. */ }
  return null
}

async function discover(): Promise<BlenderInstallation | null> {
  if (process.env.KUN_BLENDER_BINARY) return inspectBlenderInstallation(process.env.KUN_BLENDER_BINARY, true)
  const paths = await candidates()
  // Prefer Blender itself over an installed compatible fork.
  for (const path of paths.sort((a, b) => Number(/^blender/i.test(basename(b))) - Number(/^blender/i.test(basename(a))))) {
    const installation = await inspectBlenderInstallation(path)
    if (installation) return installation
  }
  return null
}

let detection: { expires: number; value: Promise<BlenderInstallation | null> } | undefined
export function findBlender(refresh = false): Promise<BlenderInstallation | null> {
  if (!detection || refresh || detection.expires <= Date.now()) {
    detection = { expires: Date.now() + 15_000, value: discover().catch(() => null) }
  }
  return detection.value
}

export async function blenderStatus(refresh = false): Promise<BlenderStatus> {
  const found = await findBlender(refresh)
  return found ? { engine: found.engine, version: found.version } : null
}
