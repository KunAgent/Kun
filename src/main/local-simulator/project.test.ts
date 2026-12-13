import { chmod, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileTarget } from './backend'
import { createProjectAction } from './project'
import type { AndroidProjectCommand } from './project-adb'
import type { ProjectCommand } from './project-process'

const paths: string[] = []
afterEach(async () => { await Promise.all(paths.splice(0).map(path => rm(path, { recursive: true, force: true }))) })
const active = () => true
const result = (text = '') => ({ ok: true, text })
const sim: MobileTarget = { platform: 'ios', physical: false, id: '11111111-2222-3333-4444-555555555555' }
const phone: MobileTarget = { platform: 'ios', physical: true, id: '00008020-001C2D3E4F56789A' }

async function makeFile(path: string, text = 'fixture', executable = false) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
  if (executable) await chmod(path, 0o700)
}

async function fixture() {
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'kun-project-test-')); paths.push(parent)
  const root = join(parent, 'project with spaces'), sdk = join(parent, 'sdk')
  await mkdir(root)
  const adb = join(sdk, 'platform-tools', 'adb'), aapt = join(sdk, 'build-tools', '35.0.0', 'aapt2')
  await makeFile(adb, '', true); await makeFile(aapt, '', true)
  const target: MobileTarget = { platform: 'android', id: 'emulator-5554', physical: false, transport: '7', adbPath: adb }
  const base = join(root, 'android'), build = join(base, 'app/build/outputs/apk/debug/app-debug.apk')
  const gradle = async () => {
    await Promise.all(['settings.gradle', 'app/build.gradle', 'gradle/wrapper/gradle-wrapper.properties', 'gradle/wrapper/gradle-wrapper.jar']
      .map(name => makeFile(join(base, name))))
    await makeFile(join(base, 'gradlew'), 'must never execute', true)
  }
  const ios = () => makeFile(join(root, 'ios/My App.xcodeproj/project.pbxproj'))
  const command = vi.fn<ProjectCommand>(async () => result())
  const android = vi.fn<AndroidProjectCommand>(async () => result())
  const usbReady = vi.fn(async () => true)
  const action = createProjectAction({ platform: 'darwin', env: { PATH: `.::${root}:${join(parent, 'bin')}`, ANDROID_SERIAL: 'unrelated',
    ADB_SERVER_SOCKET: 'tcp:other:5037', NODE_OPTIONS: '--require evil', JAVA_HOME: root }, command, android, usbReady })
  return { action, command, android, usbReady, target, root, parent, base, build, aapt, gradle, ios }
}

function mockAndroidBuild(f: Awaited<ReturnType<typeof fixture>>, pathname = f.build) {
  f.command.mockImplementation(async (binary, args) => {
    if (binary === f.aapt) return result("package: name='dev.kun.sample' versionCode='1'\n")
    if (binary.endsWith('/gradlew') || binary.endsWith('/flutter')) {
      expect(args).not.toContain('adb install malicious')
      await makeFile(pathname, 'new test artifact')
    }
    return result()
  })
}

function mockIosBuild(f: Awaited<ReturnType<typeof fixture>>, physical: boolean, unsafe = false) {
  f.command.mockImplementation(async (binary, args) => {
    if (binary === '/usr/bin/xcodebuild') {
      if (args.includes('-list')) return result(JSON.stringify({ project: { schemes: ['My App'] } }))
      const output = args[args.indexOf('-derivedDataPath') + 1]
      const sdk = physical ? 'iphoneos' : 'iphonesimulator'
      const app = join(output, 'Build/Products', `Debug-${sdk}`, 'My App.app')
      await makeFile(join(app, 'Info.plist')); await makeFile(join(app, 'My App'))
      if (unsafe) await symlink(join(f.root, 'ios'), join(app, 'Outside'))
    }
    if (binary === '/usr/bin/plutil') return result(args[1] === 'CFBundleExecutable' ? 'My App\n' : 'dev.kun.sample\n')
    if (args.includes('get_app_container')) return result('/simulator/current/My App.app\n')
    if (args.includes('log')) return result('EXC_BAD_ACCESS password=secret-token')
    return result()
  })
}

describe.skipIf(process.platform === 'win32')('V4 mobile project actions (mock tools and devices)', () => {
  it('detects Gradle/Xcode/React Native/Flutter without executing anything', async () => {
    const f = await fixture()
    await f.gradle(); await f.ios()
    expect(await f.action(f.target, f.root, 'detect', '', active)).toBe('项目类型：原生；Android Gradle：已发现；Xcode：已发现。')
    await makeFile(join(f.root, 'package.json'), '{"dependencies":{"react-native":"0.78.0"}}')
    expect(await f.action(f.target, f.root, 'detect', '', active)).toContain('React Native')
    await makeFile(join(f.root, 'pubspec.yaml'), 'dependencies:\n  flutter:\n    sdk: flutter\n')
    expect(await f.action(f.target, f.root, 'detect', '', active)).toContain('Flutter')
    expect(f.command).not.toHaveBeenCalled(); expect(f.android).not.toHaveBeenCalled()
  })

  it('maps control IDs literally without returning source, external links or generated files', async () => {
    const f = await fixture()
    await makeFile(join(f.root, 'src/App.tsx'), 'const unrelated = 1;\n<Button testID="submit.*" hidden="private credential" />')
    await makeFile(join(f.root, 'src/Other.tsx'), '<Button testID="submitBar" />')
    await makeFile(join(f.root, 'node_modules/Package.tsx'), '<Button testID="submit.*" />')
    const outside = join(f.parent, 'Outside.tsx')
    await makeFile(outside, '<Button testID="submit.*" />')
    await symlink(outside, join(f.root, 'src/Linked.tsx'))
    const found = await f.action(f.target, f.root, 'locate', 'submit.*', active)
    expect(found).toBe('控件代码候选（文本匹配，需确认）：\nsrc/App.tsx:2')
    expect(f.command).not.toHaveBeenCalled()
  })

  it('uses fixed Gradle args, observed APK identity and the pinned Android transport; never returns raw logs', async () => {
    const f = await fixture(); await f.gradle(); mockAndroidBuild(f)
    f.android.mockImplementation(async (_, step) => result(step.kind === 'logs' ? 'FATAL EXCEPTION token=secret-token /home/user/a' : ''))
    expect(await f.action(f.target, f.root, 'logs', '-b all', active)).toContain('没有可验证')
    expect(await f.action(f.target, f.root, 'run', 'adb install malicious', active)).toContain('构建、安装并启动')
    expect(f.command.mock.calls[0].slice(0, 2)).toEqual([join(f.base, 'gradlew'), ['--no-daemon', '--rerun-tasks', ':app:assembleDebug']])
    const env = f.command.mock.calls[0][3].env
    expect(env).not.toHaveProperty('ADB_SERVER_SOCKET'); expect(env).not.toHaveProperty('NODE_OPTIONS')
    expect(env).not.toHaveProperty('JAVA_HOME'); expect(env.PATH).not.toContain(f.root)
    expect(f.android.mock.calls.map(([target, step]) => [target.transport, step])).toEqual([
      ['7', { kind: 'ready' }], ['7', { kind: 'install', apk: f.build, stamp: expect.any(String) }], ['7', { kind: 'launch', id: 'dev.kun.sample' }]
    ])
    const logs = await f.action(f.target, f.root, 'logs', '-b all', active)
    expect(logs).toContain('运行时崩溃'); expect(logs).not.toMatch(/secret-token|\/home\/user/)
    expect(f.android.mock.calls.at(-1)?.[1]).toEqual({ kind: 'logs', id: 'dev.kun.sample' })
    expect(await f.action({ ...f.target, transport: '8' }, f.root, 'logs', '', active)).toContain('没有可验证')
  })

  it('finds the host Flutter SDK but not Flutter executables inside the project', async () => {
    const f = await fixture(); await f.gradle()
    await makeFile(join(f.root, 'pubspec.yaml'), 'dependencies:\n  flutter:\n    sdk: flutter\n')
    await makeFile(join(f.root, 'flutter'), '', true)
    const flutter = join(f.parent, 'bin/flutter'); await makeFile(flutter, '', true)
    mockAndroidBuild(f, join(f.root, 'build/app/outputs/flutter-apk/app-debug.apk'))
    expect(await f.action(f.target, f.root, 'run', '--release', active)).toContain('构建、安装并启动')
    expect(f.command.mock.calls[0].slice(0, 2)).toEqual([flutter, ['build', 'apk', '--debug', '--no-pub']])
  })

  it('runs React Native through the native build without npm scripts or Metro', async () => {
    const f = await fixture(); await f.gradle(); mockAndroidBuild(f)
    await makeFile(join(f.root, 'package.json'), '{"dependencies":{"react-native":"0.78.0"},"scripts":{"android":"never execute"}}')
    const run = await f.action(f.target, f.root, 'run', 'npm run android', active)
    expect(run).toContain('构建、安装并启动'); expect(run).toContain('未自动启动 Metro')
    expect(f.command.mock.calls.map(([binary]) => binary)).toEqual([join(f.base, 'gradlew'), f.aapt])
  })

  it('does not build on a lost transport or install stale, symlinked or ambiguous APKs', async () => {
    const f = await fixture(); await f.gradle()
    f.android.mockResolvedValueOnce({ ok: false, text: 'private transport state' })
    expect(await f.action(f.target, f.root, 'run', '', active)).toContain('无法验证')
    expect(f.command).not.toHaveBeenCalled()
    await makeFile(f.build, 'stale apk')
    expect(await f.action(f.target, f.root, 'run', '', active)).toContain('未被本次构建更新')
    const outside = join(f.parent, 'outside.apk'); await makeFile(outside)
    await rm(f.build); await symlink(outside, f.build)
    expect(await f.action(f.target, f.root, 'run', '', active)).toContain('不在可信项目目录')
    await makeFile(join(dirname(f.build), 'second.apk'))
    expect(await f.action(f.target, f.root, 'run', '', active)).toContain('未产生唯一')
    expect(f.android.mock.calls.every(([, step]) => step.kind === 'ready')).toBe(true)
  })

  it('does not continue after cancellation, and releases the project lease after a build timeout', async () => {
    const f = await fixture(); await f.gradle()
    let valid = true
    f.command.mockImplementationOnce(async () => { valid = false; return result() })
    await expect(f.action(f.target, f.root, 'run', '', () => valid)).rejects.toThrow('SIMULATOR_SESSION_ENDED')
    f.command.mockResolvedValueOnce({ ok: false, reason: 'timeout', text: 'secret-token' })
    expect(await f.action(f.target, f.root, 'run', '', active)).toContain('超时')
    expect(f.android.mock.calls.every(([, step]) => step.kind === 'ready')).toBe(true)
  })

  it('stops after the project directory changes before install', async () => {
    const f = await fixture(); await f.gradle()
    f.command.mockImplementationOnce(async () => { await rename(f.root, `${f.root}-old`); await mkdir(f.root); return result() })
    expect(await f.action(f.target, f.root, 'run', '', active)).toContain('项目目录发生变化')
    expect(f.android.mock.calls.map(([, step]) => step.kind)).toEqual(['ready'])
  })

  it.each([false, true])('uses the selected iOS device explicitly (physical: %s)', async physical => {
    const f = await fixture(); await f.ios(); mockIosBuild(f, physical)
    const target = physical ? phone : sim
    expect(await f.action(target, f.root, 'run', '-allowProvisioningUpdates', active)).toContain('构建、安装并启动')
    const args = f.command.mock.calls.map(call => call[1])
    expect(args.find(arg => arg.includes('-destination'))).toContain(`id=${target.id}`)
    expect(args.flat()).not.toContain('-allowProvisioningUpdates'); expect(args.flat()).not.toContain('booted')
    if (physical) {
      expect(args).toContainEqual(['devicectl', 'device', 'process', 'launch', '--device', phone.id, 'dev.kun.sample'])
      expect(await f.action(phone, f.root, 'logs', '', active)).toContain('iOS 真机当前没有')
    } else {
      expect(args).toContainEqual(['simctl', 'launch', sim.id, 'dev.kun.sample'])
      const logs = await f.action(sim, f.root, 'logs', '', active)
      expect(logs).toContain('运行时崩溃'); expect(logs).not.toContain('secret-token')
      expect(f.command.mock.calls.at(-1)?.[1]).toContain('processImagePath == "/simulator/current/My App.app/My App"')
    }
  })

  it('blocks iOS app bundles with unsafe links and never calls install', async () => {
    const f = await fixture(); await f.ios(); mockIosBuild(f, false, true)
    expect(await f.action(sim, f.root, 'run', '', active)).toContain('不安全的链接')
    expect(f.command.mock.calls.some(([, args]) => args.includes('install'))).toBe(false)
  })
})
