import { setTimeout as delay } from 'node:timers/promises'
import { reserveSimulator, type SimulatorBackend, type SimulatorStream } from '../remote-simulator/service'
import type { EncodeSimulatorFrame } from '../remote-simulator/adapter'
import type { LocalSimulatorFrame, LocalSimulatorInventory } from '../../shared/local-simulator'
import type { Current, LocalSimulatorBackend, LocalSimulatorConnection } from './backend'
import { check, ended, errorCode, fail } from './ios-tools'
import { AppleUsb, iosUdid, locked, developerMode, notRunning, offline, unauthorized, type UsbForward } from './ios-usb'
import { WdaControls, wdaRequest, wdaStatus } from './ios-wda'
import { launchFailed, launchTimeout, launchWda, wdaDiagnostic, type WdaLaunch } from './ios-wda-launch'
import { IosSimctl } from './ios-simctl'

interface IosDependencies {
  usb: Pick<AppleUsb, 'discover' | 'forward' | 'devicectl'>
  simctl: Pick<IosSimctl, 'unicode' | 'screenshot'>
  launch: typeof launchWda
  send: typeof wdaRequest
}

type IosConnection = LocalSimulatorConnection & {
  target: { platform: 'ios'; id: string; physical: boolean; wdaUrl?: string }
  unicode?: true
}
const stalled = new Set(['SIMULATOR_FRAME_STALE', 'SIMULATOR_STREAM_ENDED', 'SIMULATOR_FRAME_TIMEOUT'])

export class IosSimulatorBackend implements LocalSimulatorBackend {
  private readonly deps: IosDependencies
  constructor(private readonly xcode: SimulatorBackend, private readonly encode?: EncodeSimulatorFrame, deps: Partial<IosDependencies> = {}) {
    this.deps = { usb: new AppleUsb(), simctl: new IosSimctl(), launch: launchWda, send: wdaRequest, ...deps }
  }

  async list(current: Current): Promise<LocalSimulatorInventory> {
    if (!this.xcode.supported()) return { devices: [], issue: 'unsupported' }
    const [simulators, physical, axe] = await Promise.allSettled([
      this.xcode.list(current), this.deps.usb.discover(current), this.xcode.available()
    ])
    check(current)
    const virtual = simulators.status === 'fulfilled' ? simulators.value.map(device => ({
      id: device.udid, name: device.name,
      runtime: device.runtime.replace('com.apple.CoreSimulator.SimRuntime.iOS-', 'iOS ').replaceAll('-', '.'),
      booted: device.state === 'Booted'
    })) : []
    const phones = physical.status === 'fulfilled' ? physical.value.map(device => ({
      id: 'usb:' + device.udid, name: device.name, runtime: device.runtime,
      booted: device.state !== 'offline', kind: 'physical' as const, state: device.state
    })) : []
    const issue = simulators.status === 'rejected' ? 'xcode' : axe.status === 'rejected' || !axe.value ? 'axe' : undefined
    return { devices: [...virtual, ...phones], ...(issue ? { issue } : {}) }
  }

  async connect(deviceId: string, current: Current, options?: { wdaProject?: string }): Promise<IosConnection> {
    check(current)
    if (!this.xcode.supported()) return fail('SIMULATOR_UNSUPPORTED')
    if (deviceId.startsWith('usb:')) return this.connectUsb(deviceId.slice(4), current, options?.wdaProject)
    if (!await this.xcode.available()) return fail('SIMULATOR_AXE_REQUIRED')
    // AXe can also target a phone; pass through only an exact simulator list entry.
    const device = (await this.xcode.list(current)).find(d => d.udid === deviceId)
    if (!device) return fail('SIMULATOR_NOT_FOUND')
    check(current)
    const release = reserveSimulator(device.udid)
    let stream: SimulatorStream | undefined, stopping: Promise<void> | undefined, stopped = false
    let reading: Promise<LocalSimulatorFrame> | undefined, inputFlight: Promise<void> | undefined
    let watch: ReturnType<typeof setInterval> | undefined
    const active = () => !stopped && current()
    const stop = () => {
      stopped = true
      clearInterval(watch)
      return stopping ??= (async () => {
        try {
          // Do not release the device until any uncertain input has stopped; stopping the stream unblocks pending reads.
          if (inputFlight) await Promise.allSettled([inputFlight])
          await stream?.stop()
        } finally { release() }
      })()
    }
    try {
      if (device.state !== 'Booted') await this.xcode.boot(device.udid, active)
      check(active)
      const unicode = await this.deps.simctl.unicode(device.udid, active).catch(() => undefined)
      check(active)
      let retryAt = 0, retryMs = 1_000
      const defer = () => { retryAt = Date.now() + retryMs; retryMs = Math.min(16_000, retryMs * 2) }
      const recoverable = (error: unknown) => !!this.encode && stalled.has(errorCode(error))
      try { stream = await this.xcode.stream(device.udid, active) } catch (error) {
        check(active)
        if (!recoverable(error)) throw error
        defer()
      }
      check(active)
      const capture = async () => {
        check(active)
        if (!stream && Date.now() >= retryAt) {
          try { stream = await this.xcode.stream(device.udid, active) } catch (error) {
            check(active)
            if (!recoverable(error)) throw error
            defer()
          }
        }
        if (stream) {
          try {
            const frame = await stream.frame()
            check(active)
            retryMs = 1_000
            return frame
          } catch (error) {
            check(active)
            if (!recoverable(error)) throw error
            await stream.stop()
            stream = undefined
            defer()
          }
        }
        check(active)
        if (!this.encode) return fail('SIMULATOR_FRAME_TIMEOUT')
        return this.deps.simctl.screenshot(device.udid, active, this.encode)
      }
      watch = setInterval(() => { if (!active()) void stop().catch(() => {}) }, 50)
      watch.unref()
      return {
        target: { platform: 'ios', id: device.udid, physical: false }, ...(unicode ? { unicode: true as const } : {}),
        frame: () => {
          check(active)
          return reading ??= capture().finally(() => { reading = undefined })
        },
        input: async input => {
          check(active)
          if (inputFlight) return fail('SIMULATOR_BUSY')
          if (input.kind === 'button' && input.button !== 'home' && input.button !== 'lock') return fail('SIMULATOR_INVALID_INPUT')
          if (input.kind === 'text' && !/^[\x20-\x7e]+$/.test(input.text)) {
            if (!unicode) return fail('SIMULATOR_IOS_UNICODE_UNAVAILABLE')
            inputFlight = unicode(input.text)
          } else inputFlight = this.xcode.input(device.udid, input.kind === 'button' ? { kind: 'button', button: input.button === 'home' ? 'home' : 'lock' } : input, active)
          try { await inputFlight; check(active) } finally { inputFlight = undefined }
        },
        stop
      }
    } catch (error) { await stop().catch(() => {}); check(current); throw error }
  }

  private async connectUsb(udid: string, current: Current, project?: string): Promise<IosConnection> {
    if (!iosUdid(udid)) return fail('SIMULATOR_NOT_FOUND')
    if (!this.encode) return fail('SIMULATOR_UNSUPPORTED')
    const device = (await this.deps.usb.discover(current)).find(d => d.udid === udid)
    check(current)
    if (!device) return fail('SIMULATOR_NOT_FOUND')
    if (device.state === 'unauthorized') return fail(unauthorized)
    if (device.state === 'offline') return fail(offline)
    if (device.state === 'setup') return fail(device.issue === locked ? locked : developerMode)
    const release = reserveSimulator('usb:' + device.udid.toUpperCase())
    let forward: UsbForward | undefined, launch: WdaLaunch | undefined, controls: WdaControls | undefined
    let stopped = false, stopping: Promise<void> | undefined, watch: ReturnType<typeof setInterval> | undefined
    const active = () => !stopped && current()
    const stop = () => {
      stopped = true
      clearInterval(watch)
      return stopping ??= (async () => {
        try { await controls?.close(() => true) }
        finally {
          try { await Promise.allSettled([forward?.close(), launch?.close()]) } finally { release() }
        }
      })()
    }
    try {
      forward = await this.deps.usb.forward(device, active, path => !!controls?.owns(path))
      const send = this.deps.send(forward.url)
      try { await wdaStatus(send, active) } catch (error) {
        check(active)
        if (errorCode(error) !== notRunning || project === undefined) throw error
        launch = await this.deps.launch(project, device, active, (args, still, fallback) => this.deps.usb.devicectl(args, still, fallback))
        let exited: Awaited<WdaLaunch['done']> | undefined
        void launch.done.then(result => { exited = result })
        const deadline = Date.now() + 55_000
        for (;;) {
          check(active)
          if (exited) return fail(wdaDiagnostic(exited, launchFailed))
          if (Date.now() >= deadline) return fail(launchTimeout)
          try { await wdaStatus(send, active); break } catch (failure) { if (errorCode(failure) !== notRunning) throw failure }
          await delay(400)
        }
      }
      check(active)
      controls = new WdaControls(send, this.encode)
      await controls.start(active)
      check(active)
      watch = setInterval(() => { if (!active()) void stop().catch(() => {}) }, 50)
      watch.unref()
      return { target: { platform: 'ios', id: device.udid, physical: true, wdaUrl: forward.url }, unicode: true,
        frame: () => controls!.frame(active), input: input => controls!.input(input, active), stop }
    } catch (error) { await stop(); check(current); throw error }
  }
}
