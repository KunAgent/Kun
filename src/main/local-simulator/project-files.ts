import { constants, type Stats } from 'node:fs'
import { access, lstat, open, opendir, realpath } from 'node:fs/promises'
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export const inside = (root: string, path: string) => {
  const rel = relative(root, path)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export const hasAsciiControlChar = (value: string) => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export async function projectRoot(selected: string) {
  if (!isAbsolute(selected) || hasAsciiControlChar(selected)) return
  try {
    if (!(await lstat(selected)).isDirectory()) return
    const canonical = await realpath(selected)
    const identity = await lstat(canonical)
    if (!identity.isDirectory() || dirname(canonical) === canonical) return
    return { path: canonical, identity: `${identity.dev}:${identity.ino}:${identity.birthtimeMs}`, unchanged: async () => {
      try {
        const file = await lstat(canonical)
        return await realpath(selected) === canonical && file.isDirectory() && file.dev === identity.dev && file.ino === identity.ino && file.birthtimeMs === identity.birthtimeMs
      } catch { return false }
    } }
  } catch { return undefined }
}

export const fileStamp = (stat: Stats) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`

export async function contained(root: string, name: string, type: 'file' | 'dir' = 'file') {
  const path = resolve(root, name)
  if (!inside(root, path)) return
  try {
    // Reject symlinks even when the current destination happens to be inside the project.
    if (await realpath(path) !== path) return
    const entry = await lstat(path)
    if (type === 'file' ? entry.isFile() && entry.nlink === 1 : entry.isDirectory()) return path
  } catch { return undefined }
}

export async function smallText(path: string, limit = 256 * 1024) {
  try {
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) return
      const bytes = Buffer.alloc(stat.size + 1)
      let used = 0
      while (used < bytes.length) {
        const read = await file.read(bytes, used, bytes.length - used, null)
        if (!read.bytesRead) break
        used += read.bytesRead
      }
      if (used <= limit && !bytes.subarray(0, used).includes(0)) return bytes.toString('utf8', 0, used)
    } finally { await file.close() }
  } catch { return undefined }
}

export async function boundedNames(path: string, limit = 256) {
  const names: string[] = []
  try {
    const dir = await opendir(path)
    for await (const entry of dir) {
      if (names.length >= limit) return
      names.push(entry.name)
    }
    return names.sort()
  } catch { return undefined }
}

export type Layout = { framework: 'Flutter' | 'React Native' | '原生' | '未知'; android: string[]; ios: string[] }
const cleanName = (name: string) => name.length <= 140 && !name.startsWith('-') && !hasAsciiControlChar(name) && /^[\p{L}\p{N}_. ()@+-]+$/u.test(name)

export async function detectLayout(root: string): Promise<Layout> {
  const pub = await contained(root, 'pubspec.yaml')
  const pubText = pub ? await smallText(pub) ?? '' : ''
  const pkg = await contained(root, 'package.json')
  let reactNative = false
  try {
    const data = pkg ? JSON.parse(await smallText(pkg) ?? '{}') : {}
    reactNative = [data?.dependencies, data?.devDependencies].some(value => typeof value?.['react-native'] === 'string')
  } catch { /* malformed manifests do not select a framework */ }
  const flutter = /^[ \t]+flutter:[ \t]*(?:#.*)?\r?\n[ \t]+sdk:[ \t]*flutter\b/m.test(pubText)
  const android: string[] = [], ios: string[] = []
  for (const rel of ['', 'android']) {
    if (rel && !await contained(root, rel, 'dir')) continue
    const hasSettings = await contained(root, join(rel, 'settings.gradle')) || await contained(root, join(rel, 'settings.gradle.kts'))
    const hasBuild = await contained(root, join(rel, 'app/build.gradle')) || await contained(root, join(rel, 'app/build.gradle.kts'))
    if (hasSettings && hasBuild) android.push(rel)
  }
  for (const rel of ['', 'ios']) {
    if (rel && !await contained(root, rel, 'dir')) continue
    const candidates = await boundedNames(join(root, rel)) ?? []
    for (const name of candidates) {
      const marker = name.endsWith('.xcworkspace') ? 'contents.xcworkspacedata' : name.endsWith('.xcodeproj') ? 'project.pbxproj' : ''
      if (marker && cleanName(name) && await contained(root, join(rel, name, marker))) ios.push(join(rel, name))
    }
  }
  return { framework: flutter ? 'Flutter' : reactNative ? 'React Native' : android.length || ios.length ? '原生' : '未知', android, ios }
}

const excluded = /^(?:node_modules|build|dist|vendor|pods|deriveddata|gradle|coverage|out|target|generated|fixtures?)$/i
const extensions = new Set(['.kt', '.java', '.xml', '.swift', '.m', '.mm', '.storyboard', '.xib', '.dart', '.js', '.jsx', '.ts', '.tsx'])
export async function locateControl(root: string, query: string, active: () => boolean) {
  const text = query.trim()
  if (!text || text.length > 180 || hasAsciiControlChar(text)) return '请输入要查找的控件文本、资源 ID 或类名（最多 180 字符）。'
  const exact = text.toLowerCase()
  const tail = exact.split(/[/.:]/).at(-1) ?? ''
  const wanted = tail.length >= 3 && tail !== exact ? [exact, tail] : [exact]
  const dirs = [{ rel: '', depth: 0 }]
  const hits: { path: string; line: number; rank: number }[] = []
  let examined = 0, budget = 8 * 1024 * 1024, scanned = 0
  for (let index = 0; index < dirs.length && examined < 1800 && budget > 0 && active(); index++) {
    const { rel, depth } = dirs[index]
    const dir = rel ? await contained(root, rel, 'dir') : root
    if (!dir) continue
    try {
      const listing = await opendir(dir)
      for await (const entry of listing) {
        if (++examined > 1800 || budget <= 0 || !active()) break
        const name = entry.name, child = join(rel, name)
        if (name.startsWith('.') || !cleanName(name) || child.length > 200) continue
        if (entry.isDirectory() && depth < 9 && !excluded.test(name)) dirs.push({ rel: child, depth: depth + 1 })
        if (!entry.isFile() || !extensions.has(extname(name).toLowerCase())) continue
        const file = await contained(root, child)
        const contents = file ? await smallText(file, Math.min(budget, 192 * 1024)) : undefined
        if (!contents) continue
        budget -= Buffer.byteLength(contents); scanned++
        let matched = 0
        for (const [i, line] of contents.split(/\r?\n/).entries()) {
          const lower = line.toLowerCase()
          const match = wanted.findIndex(value => lower.includes(value))
          if (match < 0) continue
          const ui = /\b(?:testid|accessibility(?:label|identifier|id)|android:id|contentdescription|text|label|identifier)\b/i.test(line)
          hits.push({ path: child.split(sep).join('/'), line: i + 1, rank: (match === 0 ? 4 : 0) + (ui ? 2 : 0) })
          if (++matched >= 3) break
        }
      }
    } catch { /* an unreadable directory is not a source candidate */ }
  }
  hits.sort((a, b) => b.rank - a.rank || a.path.localeCompare(b.path) || a.line - b.line)
  return hits.length ? `控件代码候选（文本匹配，需确认）：\n${hits.slice(0, 10).map(hit => `${hit.path}:${hit.line}`).join('\n')}`
    : `在受限的本地源码扫描中未找到控件候选（检查了 ${scanned} 个文件）。`
}

export async function executable(path: string) {
  if (!isAbsolute(path)) return
  try {
    const canonical = await realpath(path)
    if (!(await lstat(canonical)).isFile()) return
    await access(canonical, constants.X_OK)
    return canonical
  } catch { return undefined }
}

export async function toolEnvironment(source: NodeJS.ProcessEnv, root: string, path: string[]): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { PATH: path.join(delimiter), LANG: 'en_US.UTF-8' }
  for (const key of ['HOME', 'TMPDIR', 'JAVA_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'GRADLE_USER_HOME', 'FLUTTER_ROOT', 'PUB_CACHE', 'DEVELOPER_DIR']) {
    const value = source[key]
    if (!value || !isAbsolute(value) || hasAsciiControlChar(value)) continue
    try {
      const path = await realpath(value)
      if (path !== root && !inside(root, path) && (await lstat(path)).isDirectory()) env[key] = path
    } catch { /* ignore missing or redirected runtime paths */ }
  }
  return env
}

export async function toolPaths(source: NodeJS.ProcessEnv, root: string) {
  const candidates = [...(source.PATH ?? '').split(delimiter).slice(0, 80), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
  const trusted = new Set<string>()
  for (const entry of candidates) {
    if (!isAbsolute(entry) || hasAsciiControlChar(entry)) continue
    try {
      const path = await realpath(entry)
      if (path !== root && !inside(root, path) && (await lstat(path)).isDirectory()) trusted.add(path)
    } catch { /* unavailable tool path */ }
  }
  return [...trusted]
}
