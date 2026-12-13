import { lstat, opendir, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { MobileTarget } from './backend'
import { appId } from './project-adb'
import { boundedNames, contained, executable, fileStamp, inside, type Layout } from './project-files'
import { failedStage, type CommandResult } from './project-process'

export type Tool = (binary: string, args: string[], options?: { cwd?: string; timeout?: number }) => Promise<CommandResult>
export type FindTool = (name: string) => Promise<string | undefined>
export type AndroidArtifact = { path: string; id: string; stamp: string; unchanged: () => Promise<boolean> }
export type IosArtifact = { path: string; id: string; executable: string }
const buildTimeout = 10 * 60_000
const xcode = '/usr/bin/xcodebuild'
export const xcrun = '/usr/bin/xcrun'
export const iosBundleId = (id: string) => id.length <= 180 && /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(id) && !/\s/.test(id)
const executableName = (name: string) => name.length <= 140 && /^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(name) && !/[\r\n]/.test(name)

async function receipt(path: string) {
  try {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || await realpath(path) !== path) return
    return fileStamp(stat)
  } catch { return undefined }
}

async function aapt(target: MobileTarget, root: string) {
  if (!target.adbPath || !isAbsolute(target.adbPath)) return
  // Reuse the SDK already selected by the simulator backend, not project local.properties.
  const sdk = dirname(dirname(target.adbPath))
  const versions = (await boundedNames(join(sdk, 'build-tools'), 100) ?? []).filter(v => /^\d+\.\d+\.\d+$/.test(v))
  versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  for (const version of versions) {
    const path = await executable(join(sdk, 'build-tools', version, 'aapt2'))
    if (path && inside(sdk, path) && !inside(root, path)) return path
  }
}

export async function androidBuild(target: MobileTarget, root: string, layout: Layout, run: Tool, find: FindTool): Promise<AndroidArtifact | string> {
  if (layout.android.length !== 1) return '未找到唯一的 Android :app Gradle 项目；请选择包含该项目的目录。'
  const aapt2 = await aapt(target, root)
  if (!aapt2) return 'Android SDK Build-Tools 缺少可验证 APK 应用 ID 的 aapt2；请安装 SDK Build-Tools。'
  const flutter = layout.framework === 'Flutter'
  const base = layout.android[0]
  const output = flutter ? 'build/app/outputs/flutter-apk' : join(base, 'app/build/outputs/apk/debug')
  const apkNames = async () => {
    const dir = await contained(root, output, 'dir')
    return (dir ? await boundedNames(dir, 64) ?? [] : []).filter(name => name.endsWith('.apk'))
  }
  const before = new Map<string, string | undefined>()
  for (const name of await apkNames()) before.set(name, await receipt(join(root, output, name)))
  let result: CommandResult
  if (flutter) {
    const binary = await find('flutter')
    if (!binary) return '未找到可信的 Flutter SDK。请先安装 Flutter 并将其 bin 目录加入本机 PATH。'
    result = await run(binary, ['build', 'apk', '--debug', '--no-pub'], { timeout: buildTimeout })
  } else {
    const wrapper = await contained(root, join(base, 'gradlew'))
    if (!wrapper || await executable(wrapper) !== wrapper) return '未找到项目内可执行的 gradlew；不会从 PATH 启动 Gradle 或执行包管理器脚本。'
    const properties = await contained(root, join(base, 'gradle/wrapper/gradle-wrapper.properties'))
    const jar = await contained(root, join(base, 'gradle/wrapper/gradle-wrapper.jar'))
    if (!properties || !jar) return 'Gradle Wrapper 文件缺失、不安全或位于项目目录外。'
    result = await run(wrapper, ['--no-daemon', '--rerun-tasks', ':app:assembleDebug'], { cwd: join(root, base), timeout: buildTimeout })
  }
  if (!result.ok) return failedStage('Android 构建', result)
  const names = await apkNames()
  if (names.length !== 1 || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,139}\.apk$/.test(names[0])) return '构建未产生唯一的标准调试 APK；不自动选择分包、自定义变体或输出目录。'
  const path = await contained(root, join(output, names[0]))
  const stamp = path ? await receipt(path) : undefined
  if (!path || !stamp) return '调试 APK 不在可信项目目录内或不是普通文件。'
  // Gradle/Flutter may report UP-TO-DATE. Ordinary success alone cannot prove that
  // a pre-existing file came from this invocation, so don't automatically install it.
  if (before.get(names[0]) === stamp) return '调试 APK 未被本次构建更新；请在本地 IDE 重新生成 APK 后再试。'
  const info = await run(aapt2, ['dump', 'badging', path])
  const ids = [...(info.stdout ?? info.text).matchAll(/^package: name='([^'\r\n]+)'/gm)]
  const id = ids.length === 1 ? ids[0][1] : ''
  if (!info.ok || (info.stdoutTruncated ?? info.truncated) || !appId(id)) return '无法从调试 APK 验证唯一的应用 ID，未安装。'
  return { path, id, stamp, unchanged: async () => await receipt(path) === stamp }
}

function chooseXcodeRoot(roots: string[]) {
  const workspaces = roots.filter(path => path.endsWith('.xcworkspace'))
  if (workspaces.length === 1 && roots.every(path => dirname(path) === dirname(workspaces[0]))) return workspaces[0]
  return roots.length === 1 ? roots[0] : undefined
}

export async function iosBuild(target: MobileTarget, root: string, temp: string, layout: Layout, run: Tool, find: FindTool): Promise<IosArtifact | string> {
  if (!layout.ios.length) return '未发现安全的 Xcode workspace 或 project。'
  const flutter = layout.framework === 'Flutter'
  const sdk = target.physical ? 'iphoneos' : 'iphonesimulator'
  let outputRoot: string, output: string
  if (flutter) {
    const binary = await find('flutter')
    if (!binary) return '未找到可信的 Flutter SDK。请先安装 Flutter 并将其 bin 目录加入本机 PATH。'
    outputRoot = root; output = join('build/ios', sdk)
    const estimated = await contained(root, join(output, 'Runner.app', 'Info.plist'))
    const before = estimated ? await receipt(estimated) : undefined
    const build = await run(binary, ['build', 'ios', '--debug', '--no-pub', ...(target.physical ? [] : ['--simulator'])], { timeout: buildTimeout })
    if (!build.ok) return failedStage('Flutter iOS 构建', build)
    const built = await contained(root, join(output, 'Runner.app', 'Info.plist'))
    if (!built || before === await receipt(built)) return 'Flutter 未产生新的标准 Runner.app；不自动安装旧构建或自定义产物。'
  } else {
    const container = chooseXcodeRoot(layout.ios)
    if (!container) return '检测到多个 Xcode workspace/project；请选择仅包含一个应用工程的目录。'
    const path = await contained(root, container, 'dir')
    if (!path) return 'Xcode 工程路径不可用或不安全。'
    const flag = container.endsWith('.xcworkspace') ? '-workspace' : '-project'
    const configuration = [flag, path, '-disableAutomaticPackageResolution', '-skipPackageUpdates']
    const listed = await run(xcode, [...configuration, '-list', '-json'], { timeout: 35_000 })
    if (!listed.ok || (listed.stdoutTruncated ?? listed.truncated)) return failedStage('查找 Xcode scheme', listed)
    let schemes: string[] = []
    try {
      const data = JSON.parse((listed.stdout ?? listed.text).trim())
      const raw: unknown = data?.[flag.slice(1)]?.schemes
      if (Array.isArray(raw) && raw.length <= 128) schemes = raw.filter((name): name is string => typeof name === 'string' && executableName(name))
    } catch { /* never run an unverified scheme */ }
    const preferred = basename(container).replace(/\.(?:xcworkspace|xcodeproj)$/, '')
    const scheme = schemes.includes(preferred) ? preferred : schemes.length === 1 ? schemes[0] : undefined
    if (!scheme) return '未发现唯一可用的 Xcode scheme；请在 Xcode 共享标准应用 scheme。'
    const build = await run(xcode, [...configuration, '-scheme', scheme, '-configuration', 'Debug', '-sdk', sdk,
      '-destination', `id=${target.id}`, '-derivedDataPath', temp, 'build'], { timeout: buildTimeout })
    if (!build.ok) return failedStage('Xcode 构建', build)
    outputRoot = temp; output = join('Build/Products', `Debug-${sdk}`)
  }
  const dir = await contained(outputRoot, output, 'dir')
  const bundles = (dir ? await boundedNames(dir, 128) ?? [] : []).filter(name => name.endsWith('.app'))
  if (bundles.length !== 1 || !executableName(bundles[0]) || (flutter && bundles[0] !== 'Runner.app')) return '构建未产生唯一可信的调试 .app。'
  const relative = join(output, bundles[0]); const path = await contained(outputRoot, relative, 'dir')
  const plist = await contained(outputRoot, join(relative, 'Info.plist'))
  if (!path || !plist) return 'iOS 应用或 Info.plist 路径不安全。'
  const get = async (key: string) => run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', '--', plist])
  const [bundle, exec] = await Promise.all([get('CFBundleIdentifier'), get('CFBundleExecutable')])
  const id = (bundle.stdout ?? bundle.text).trim(), binary = (exec.stdout ?? exec.text).trim()
  if (!bundle.ok || !exec.ok || (bundle.stdoutTruncated ?? bundle.truncated) || (exec.stdoutTruncated ?? exec.truncated) || !iosBundleId(id) || !executableName(binary) || !await contained(outputRoot, join(relative, binary))) {
    return '无法验证 iOS 调试应用的 Bundle ID 或可执行文件，未安装。'
  }
  return { path, id, executable: binary }
}

export async function safeIosApp(root: string, current: () => boolean) {
  const dirs = [root]
  let count = 0, bytes = 0
  try {
    for (let i = 0; i < dirs.length; i++) {
      const dir = dirs[i]
      if (!current() || await realpath(dir) !== dir || !(await lstat(dir)).isDirectory()) return false
      for await (const entry of await opendir(dir)) {
        if (!current() || ++count > 16_000) return false
        const path = join(dir, entry.name)
        const stat = await lstat(path)
        if (stat.isDirectory()) dirs.push(path)
        else if (stat.isFile() && stat.nlink === 1) {
          bytes += stat.size
          if (bytes > 1024 * 1024 * 1024) return false
        } else return false
      }
    }
    return current()
  } catch { return false }
}
