import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { MobileTarget } from './backend'
import { AppleUsb, iosUdid } from './ios-usb'
import { projectAdb, validTransport, type AndroidProjectCommand } from './project-adb'
import { androidBuild, iosBuild, safeIosApp, xcrun, type FindTool, type Tool } from './project-build'
import { detectLayout, executable, hasAsciiControlChar, inside, locateControl, projectRoot, toolEnvironment, toolPaths } from './project-files'
import { failedStage, requireCurrent, runProjectCommand, summarizeDiagnostics, type ProjectCommand } from './project-process'

type Action = 'detect' | 'run' | 'logs' | 'locate'
type App = { id: string; executable?: string }
type Dependencies = {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  command: ProjectCommand
  android: AndroidProjectCommand
  usbReady: (target: MobileTarget, current: () => boolean) => Promise<boolean>
}
const defaults: Dependencies = {
  platform: process.platform, env: process.env, command: runProjectCommand, android: projectAdb,
  usbReady: async (target, current) => (await new AppleUsb().discover(current)).some(device =>
    device.udid.toUpperCase() === target.id.toUpperCase() && device.state === 'ready')
}

const revoked = 'SIMULATOR_PROJECT_PATH_CHANGED'
const deviceDiagnostic = '选定设备的连接已失效或无法验证；请重新连接该设备。'
const simulatorId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const platformName = (target: MobileTarget) => target.platform === 'android' ? 'Android' : 'iOS'
const validTarget = (target: MobileTarget) => target.platform === 'android'
  ? !!target.adbPath && isAbsolute(target.adbPath) && !/\s/.test(target.id) && validTransport(target.transport ?? '') &&
    (target.physical ? /^[A-Za-z0-9_.-]{1,120}$/.test(target.id) && !/^emulator-/.test(target.id) : /^emulator-\d{4,5}$/.test(target.id))
  : !/\s/.test(target.id) && (target.physical ? iosUdid(target.id) : simulatorId.test(target.id))

export function createProjectAction(deps: Dependencies = defaults) {
  const builds = new Map<string, { app: App; expires: number }>()
  const runningRoots = new Set<string>(), runningTargets = new Set<string>()
  return async (target: MobileTarget, selected: string, action: Action, query: string, current: () => boolean): Promise<string> => {
    requireCurrent(current)
    const root = await projectRoot(selected)
    requireCurrent(current)
    if (!root) return '项目目录无效或不可读取；请在本机重新选择项目目录。'
    const check = async () => {
      requireCurrent(current)
      if (!await root.unchanged()) throw new Error(revoked)
      requireCurrent(current)
    }
    try {
      await check()
      if (action === 'locate') {
        const matches = await locateControl(root.path, query, current)
        await check()
        return matches
      }
      const layout = await detectLayout(root.path)
      await check()
      const name = platformName(target)
      const matches = layout[target.platform]
      if (action === 'detect') {
        return `项目类型：${layout.framework}；Android Gradle：${layout.android.length ? '已发现' : '未发现'}；Xcode：${layout.ios.length ? '已发现' : '未发现'}。${matches.length ? '' : ` 未发现 ${name} 目标所需的本地工程。`}`
      }
      if (!matches.length) return `未发现 ${name} 目标所需的本地工程，请选择含原生平台目录的项目。`
      if (deps.platform === 'win32' || target.platform === 'ios' && deps.platform !== 'darwin') return `${name} 项目动作在当前主机上不可用。`
      if (!validTarget(target)) return deviceDiagnostic
      if (action === 'logs' && target.platform === 'ios' && target.physical) return 'iOS 真机当前没有可安全按应用筛选的历史日志接口；请使用本地 Xcode 或 Console 查看。'
      const paths = await toolPaths(deps.env, root.path)
      const env = await toolEnvironment(deps.env, root.path, paths)
      const run: Tool = async (binary, args, options = {}) => {
        await check()
        const cwd = options.cwd ?? root.path
        if (cwd !== root.path && (!inside(root.path, cwd) || await realpath(cwd).catch(() => '') !== cwd)) throw new Error(revoked)
        requireCurrent(current)
        const result = await deps.command(binary, args, current, { cwd, env, timeout: options.timeout ?? 12_000 })
        await check()
        return result
      }
      const find: FindTool = async name => {
        for (const dir of paths) {
          const binary = await executable(join(dir, name))
          if (binary && !inside(root.path, binary)) return binary
        }
      }
      const ready = async () => {
        await check()
        if (target.platform === 'android') {
          const result = await deps.android(target, { kind: 'ready' }, current)
          await check()
          return result.ok
        }
        if (!target.physical) return (await run(xcrun, ['simctl', 'getenv', target.id, 'HOME'])).ok
        const result = await deps.usbReady(target, current).catch(() => false)
        await check()
        return result
      }
      const targetKey = `${target.platform}:${target.id.toLowerCase()}:${target.transport ?? ''}`
      const key = `${targetKey}\0${root.identity}\0${root.path}`
      if (action === 'logs') {
        if (runningRoots.has(root.path) || runningTargets.has(targetKey)) return '构建、安装或启动进行中，暂不读取设备日志。'
        const cached = builds.get(key)
        const app = cached && cached.expires > Date.now() ? cached.app : undefined
        if (!app) return '没有可验证的应用标识；请先使用此项目动作构建并安装到当前设备。'
        if (target.platform === 'ios' && !await ready()) return deviceDiagnostic
        let logs
        if (target.platform === 'android') {
          await check()
          logs = await deps.android(target, { kind: 'logs', id: app.id }, current)
        } else {
          const result = await run(xcrun, ['simctl', 'get_app_container', target.id, app.id, 'app'])
          const path = (result.stdout ?? result.text).trim()
          if (!result.ok || (result.stdoutTruncated ?? result.truncated) || !isAbsolute(path) || path.length > 600 || !path.endsWith('.app') || hasAsciiControlChar(path) || /["\\]/.test(path) || !app.executable) {
            return '无法验证当前模拟器中的应用容器，未读取日志。'
          }
          const image = `${path}/${app.executable}`
          logs = await run(xcrun, ['simctl', 'spawn', target.id, 'log', 'show', '--last', '3m', '--style', 'compact', '--predicate', `processImagePath == "${image}"`])
        }
        await check()
        if (!logs.ok) return logs.reason ? failedStage('读取应用日志', logs) : '未能读取当前应用日志：设备可能断开、应用未运行，或日志接口不可用。'
        const summary = summarizeDiagnostics(logs.text) || '近期应用日志未匹配到已知错误类型；原始日志不会回传。'
        return logs.truncated ? `仅分析了日志末尾的有界窗口。\n${summary}` : summary
      }
      if (action !== 'run') return '不支持该项目动作。'
      if (runningRoots.has(root.path) || runningTargets.has(targetKey)) return '当前项目或目标设备已有运行任务。'
      runningRoots.add(root.path); runningTargets.add(targetKey)
      builds.delete(key)
      const remember = (app: App) => {
        if (builds.size >= 32) builds.delete(builds.keys().next().value!)
        builds.set(key, { app, expires: Date.now() + 30 * 60_000 })
      }
      try {
        if (!await ready()) return deviceDiagnostic
        if (target.platform === 'android') {
          // Ensure the published lease has a usable SDK before running a project script.
          const a = await executable(target.adbPath!)
          if (!a || a !== target.adbPath || inside(root.path, a)) return '选定设备的 Android SDK 工具路径不可用或位于项目内。'
          const build = await androidBuild(target, root.path, layout, run, find)
          if (typeof build === 'string') return build
          await check()
          if (!await build.unchanged()) return '调试 APK 在校验后发生变化，未安装。'
          await check()
          const installed = await deps.android(target, { kind: 'install', apk: build.path, stamp: build.stamp }, current)
          await check()
          if (!installed.ok) return failedStage('Android 安装', installed)
          remember({ id: build.id })
          const launch = await deps.android(target, { kind: 'launch', id: build.id }, current)
          await check()
          if (!launch.ok) return failedStage('Android 启动（已安装）', launch)
        } else {
          const temp = await mkdtemp(join(await realpath(tmpdir()), 'kun-project-'))
          try {
            const build = await iosBuild(target, root.path, temp, layout, run, find)
            if (typeof build === 'string') return build
            if (!await ready()) return deviceDiagnostic
            if (!await safeIosApp(build.path, current)) return 'iOS .app 含有不安全的链接、特殊文件或超出大小限制，未安装。'
            const install = target.physical ? ['devicectl', 'device', 'install', 'app', '--device', target.id, build.path]
              : ['simctl', 'install', target.id, build.path]
            const installed = await run(xcrun, install, { timeout: 120_000 })
            if (!installed.ok) return failedStage('iOS 安装', installed)
            remember({ id: build.id, executable: build.executable })
            if (!await ready()) return deviceDiagnostic
            const launch = target.physical ? ['devicectl', 'device', 'process', 'launch', '--device', target.id, build.id]
              : ['simctl', 'launch', target.id, build.id]
            const launched = await run(xcrun, launch, { timeout: 25_000 })
            if (!launched.ok) return failedStage('iOS 启动（已安装）', launched)
          } finally { await rm(temp, { recursive: true, force: true }) }
        }
        return `已在选定 ${name} ${target.physical ? '真机' : '模拟器'}上构建、安装并启动。${layout.framework === 'React Native' ? ' Debug 版本可能需要你在本机单独启动 Metro；未自动启动 Metro、配置端口转发或执行 npm 脚本。' : ''}`
      } finally { runningRoots.delete(root.path); runningTargets.delete(targetKey) }
    } catch (error) {
      requireCurrent(current)
      if (error instanceof Error && error.message === revoked) return '操作期间项目目录发生变化，已停止。'
      return '项目操作无法完成；请在本地检查目录权限、SDK 和构建配置。原始错误未回传。'
    }
  }
}

// The IPC caller owns directory selection, native approval for project-script execution,
// and the device lease. These controls are not a sandbox for untrusted build scripts.
export const projectAction = createProjectAction()
