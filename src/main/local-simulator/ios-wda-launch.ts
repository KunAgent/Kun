import { mkdtemp, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { Current } from './backend'
import { check, fail, record, startIosCommand, type IosCommand, type RunIosCommand } from './ios-tools'
import { developerMode, locked, unauthorized, type IosUsbDevice } from './ios-usb'

export const projectInvalid = 'SIMULATOR_IOS_WDA_PROJECT_INVALID'
export const signing = 'SIMULATOR_IOS_WDA_SIGNING_REQUIRED'
export const buildFailed = 'SIMULATOR_IOS_WDA_BUILD_FAILED'
export const runnerMissing = 'SIMULATOR_IOS_WDA_RUNNER_MISSING'
export const launchFailed = 'SIMULATOR_IOS_WDA_LAUNCH_FAILED'
export const launchTimeout = 'SIMULATOR_IOS_WDA_START_TIMEOUT'

export function wdaDiagnostic(result: Awaited<IosCommand['done']>, fallback: string) {
  const diagnostic = result.stderr.toString('utf8') + result.stdout.toString('utf8')
  if (/device is locked|unlock (the|your) (device|iphone)|passcode is enabled/i.test(diagnostic)) return locked
  if (/developer mode.*(disabled|required)|enable developer mode/i.test(diagnostic)) return developerMode
  if (/not paired|not trusted|trust this computer/i.test(diagnostic)) return unauthorized
  if (/requires a development team|provisioning profile|signing certificate|code signing|codesign|not valid for use in process/i.test(diagnostic)) return signing
  if (/not installed|application.*not found|unable to find.*test (host|runner)|failed to find.*application/i.test(diagnostic)) return runnerMissing
  return fallback
}

// A fresh allowlisted manifest is used for execution. Never run the original manifest,
// which instructs Xcode to install its local products onto the device.
export function destinationManifest(raw: unknown, installedBundle: string): object {
  const source = record(raw), config = source.TestConfigurations
  const targets = Array.isArray(config)
    ? config.filter(item => record(item).IsEnabled !== false).flatMap(item => {
      const entries = record(item).TestTargets
      return Array.isArray(entries) ? entries : []
    }) : [source.WebDriverAgentRunner]
  const matches = targets.map(record).filter(target => target.BlueprintName === 'WebDriverAgentRunner' ||
    (typeof target.TestBundlePath === 'string' && basename(target.TestBundlePath) === 'WebDriverAgentRunner.xctest'))
  if (!/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(installedBundle) || matches.length !== 1) return fail(projectInvalid)
  const target = matches[0]
  return { __xctestrun_metadata__: { FormatVersion: 2 }, TestConfigurations: [{ Name: 'WebDriverAgentRunner', IsEnabled: true,
    TestTargets: [{ BlueprintName: 'WebDriverAgentRunner', IsUITestBundle: true, UseDestinationArtifacts: true,
      TestHostBundleIdentifier: installedBundle, TestBundleDestinationRelativePath: '__TESTHOST__/PlugIns/WebDriverAgentRunner.xctest',
      TestingEnvironmentVariables: record(target.TestingEnvironmentVariables),
      EnvironmentVariables: { ...record(target.EnvironmentVariables), USE_PORT: '8100' },
      OnlyTestIdentifiers: ['UITestingUITests/testRunner'], ParallelizationEnabled: false }] }] }
}

export interface WdaLaunch {
  done: IosCommand['done']
  close(): Promise<void>
}

export async function launchWda(project: string, device: IosUsbDevice, current: Current,
  devicectl: (args: string[], current: Current, fallback?: string) => Promise<unknown>, run: RunIosCommand = startIosCommand): Promise<WdaLaunch> {
  check(current)
  if (!isAbsolute(project) || project.includes('\0') || basename(project) !== 'WebDriverAgent.xcodeproj') return fail(projectInvalid)
  let resolved: string
  try {
    resolved = await realpath(project)
    if (basename(resolved) !== 'WebDriverAgent.xcodeproj' || !(await stat(join(resolved, 'project.pbxproj'))).isFile()) return fail(projectInvalid)
  } catch { return fail(projectInvalid) }
  const dir = await mkdtemp(join(tmpdir(), 'kun-ios-wda-'))
  const cleanup = () => rm(dir, { recursive: true, force: true })
  const cwd = dirname(resolved)
  const build = (args: string[], timeout: number) => run('/usr/bin/xcodebuild', args, current, { cwd, timeout, maxBytes: 512 * 1024 })
  const destination = `platform=iOS,id=${device.udid}`
  try {
    // The explicit project allows a local build; no signing or provisioning changes,
    // no automatic package resolution, and no deployment to the attached phone.
    const result = await build(['-project', resolved, '-scheme', 'WebDriverAgentRunner', '-destination', destination,
      '-derivedDataPath', dir, '-configuration', 'Debug', '-skipPackageUpdates', '-disableAutomaticPackageResolution', '-quiet', 'build-for-testing'], 240_000).done
    check(current)
    if (!result.ok) fail(wdaDiagnostic(result, buildFailed))
    const products = join(dir, 'Build', 'Products')
    const files = (await readdir(products)).filter(file => file.endsWith('.xctestrun'))
    if (files.length !== 1) fail(projectInvalid)
    const source = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', join(products, files[0])], current).done
    check(current)
    if (!source.ok) fail(projectInvalid)
    const product = join(products, 'Debug-iphoneos', 'WebDriverAgentRunner-Runner.app', 'Info.plist')
    const info = await run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', '--', product], current).done
    check(current)
    const bundle = info.stdout.toString('utf8').trim()
    if (!info.ok || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(bundle)) fail(projectInvalid)
    const apps = record(record(await devicectl(['device', 'info', 'apps', '--device', device.udid], current, runnerMissing)).result).apps
    if (!Array.isArray(apps) || !apps.some(app => record(app).bundleIdentifier === bundle)) fail(runnerMissing)
    let raw: unknown
    try { raw = JSON.parse(source.stdout.toString('utf8')) } catch { return fail(projectInvalid) }
    const json = join(dir, 'destination.json'), manifest = join(dir, 'destination.xctestrun')
    await writeFile(json, JSON.stringify(destinationManifest(raw, bundle)), { mode: 0o600 })
    const convert = await run('/usr/bin/plutil', ['-convert', 'xml1', '-o', manifest, '--', json], current).done
    if (!convert.ok) fail(projectInvalid)
    check(current)
    const process = build(['-xctestrun', manifest, '-destination', destination, '-derivedDataPath', dir,
      '-parallel-testing-enabled', 'NO', '-quiet', 'test-without-building'], 3_600_000)
    return { done: process.done, close: async () => { try { await process.stop() } finally { await cleanup() } } }
  } catch (error) {
    await cleanup()
    check(current)
    if (error instanceof Error && /^SIMULATOR_[A-Z_]+$/.test(error.message)) throw error
    return fail(projectInvalid)
  }
}
