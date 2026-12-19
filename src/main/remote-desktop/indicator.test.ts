import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DesktopShareIndicator } from './indicator'
import { DesktopSessionPower } from './session-power'
import { PowerSaveController } from '../power-save-controller'

const state = vi.hoisted(() => {
  type MenuEntry = { label?: string; enabled?: boolean; click?: () => void }
  const trays: FakeTray[] = []
  class FakeTray {
    readonly setToolTip = vi.fn()
    readonly destroy = vi.fn()
    readonly on = vi.fn()
    readonly popUpContextMenu = vi.fn()
    readonly setContextMenu = vi.fn((entries: MenuEntry[]) => { this.entries = entries })
    entries: MenuEntry[] = []

    constructor() { trays.push(this) }
  }

  const powerSaveBlocker = { start: vi.fn(() => 0), stop: vi.fn(), isStarted: vi.fn(() => true) }
  return { FakeTray, trays, powerSaveBlocker, getLocale: vi.fn(), buildFromTemplate: vi.fn((entries: MenuEntry[]) => entries) }
})

vi.mock('electron', () => ({
  app: { getLocale: state.getLocale },
  Menu: { buildFromTemplate: state.buildFromTemplate },
  powerSaveBlocker: state.powerSaveBlocker,
  Tray: state.FakeTray
}))

vi.mock('../app-icon', () => ({
  createMultiScaleIcon: vi.fn(() => ({})),
  prepareTrayIcon: vi.fn(icon => icon)
}))

const display = { peer: '23086712678', display: '内建视网膜显示器' }

describe('DesktopShareIndicator', () => {
  beforeEach(() => {
    state.trays.length = 0
    state.getLocale.mockReturnValue('zh-CN')
  })

  it('puts the active display, mode and stop action in one native tray menu', () => {
    const indicator = new DesktopShareIndicator()
    const end = vi.fn()
    indicator.show({ ...display, mode: 'view' }, end)

    const [tray] = state.trays
    expect(tray.setToolTip).toHaveBeenCalledWith('Kun · 远程桌面')
    expect(tray.entries[0]).toEqual({ label: '正在查看 · 内建视网膜显示器 · 23086712', enabled: false })

    indicator.update({ ...display, mode: 'control' })
    expect(state.trays).toEqual([tray])
    expect(tray.entries[0].label).toBe('正在控制 · 内建视网膜显示器 · 23086712')
    tray.entries.find(entry => entry.label === '结束远控')?.click?.()
    expect(end).toHaveBeenCalledOnce()
    indicator.hide()
  })

  it('holds exactly one suspension blocker per live tray and releases it on replacement or stop', () => {
    const indicator = new DesktopShareIndicator()
    const { start, stop } = state.powerSaveBlocker
    start.mockClear().mockReturnValueOnce(0).mockReturnValueOnce(42)
    stop.mockClear()
    indicator.show({ ...display, mode: 'view' }, vi.fn())
    indicator.update({ ...display, mode: 'control' })
    expect(start).toHaveBeenCalledExactlyOnceWith('prevent-app-suspension')
    indicator.show({ ...display, mode: 'view' }, vi.fn())
    expect(stop).toHaveBeenCalledExactlyOnceWith(0)
    indicator.hide(); indicator.hide()
    expect(stop.mock.calls).toEqual([[0], [42]])
  })

  it('applies a live macOS opt-out without losing the tray or counting stopped sessions', () => {
    const power = new DesktopSessionPower('darwin')
    const first = new DesktopShareIndicator(power), second = new DesktopShareIndicator(power)
    const start = state.powerSaveBlocker.start.mockClear(), stop = state.powerSaveBlocker.stop.mockClear()
    power.setEnabled(false)
    first.show({ ...display, mode: 'view' }, vi.fn())
    second.show({ ...display, mode: 'control' }, vi.fn())
    expect(start).not.toHaveBeenCalled()
    power.setEnabled(true)
    power.setEnabled(true)
    expect(start).toHaveBeenCalledExactlyOnceWith('prevent-app-suspension')
    first.releasePower()
    first.hide()
    expect(stop).not.toHaveBeenCalled()
    power.setEnabled(false)
    expect(stop).toHaveBeenCalledExactlyOnceWith(0)
    expect(state.trays[1].destroy).not.toHaveBeenCalled()
    power.setEnabled(true)
    second.releasePower()
    expect(state.trays[1].destroy).not.toHaveBeenCalled()
    power.setEnabled(false)
    power.setEnabled(true)
    second.hide()
    expect(start).toHaveBeenCalledTimes(2)
    expect(stop).toHaveBeenCalledTimes(2)
  })

  it('migrates the reference and does not release app-wide power on shutdown', () => {
    const power = new DesktopSessionPower('darwin')
    const start = state.powerSaveBlocker.start.mockClear(), stop = state.powerSaveBlocker.stop.mockClear()
    const blocker = { start: vi.fn(() => 9), stop: vi.fn(), isStarted: () => true }
    const controller = new PowerSaveController(blocker)
    controller.setAppKeepAwake(true)
    const close = power.open()
    expect(start).toHaveBeenCalledOnce()
    power.setController(controller)
    expect(stop).toHaveBeenCalledOnce()
    power.setController(undefined)
    expect(start).toHaveBeenCalledTimes(2)
    power.setController(controller)
    power.shutdown()
    power.setEnabled(true)
    const late = power.open()
    controller.setAppKeepAwake(false)
    expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(9)
    late(); close(); close()
    expect(blocker.start).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledTimes(2)
  })

  it.each(['win32', 'linux'] as const)('preserves the existing blocker on %s', platform => {
    const power = new DesktopSessionPower(platform)
    power.setEnabled(false)
    const start = state.powerSaveBlocker.start.mockClear(), stop = state.powerSaveBlocker.stop.mockClear()
    const close = power.open()
    expect(start).toHaveBeenCalledExactlyOnceWith('prevent-app-suspension')
    close(); close()
    expect(stop).toHaveBeenCalledOnce()
  })

  it('keeps the stop action on native failure without releasing an unowned reference', () => {
    const power = new DesktopSessionPower('darwin')
    const indicator = new DesktopShareIndicator(power), end = vi.fn()
    const stop = state.powerSaveBlocker.stop.mockClear()
    state.powerSaveBlocker.start.mockImplementationOnce(() => { throw Error('unavailable') })
    indicator.show({ ...display, mode: 'control' }, end)
    state.trays[0].entries.find(entry => entry.label === '结束远控')?.click?.()
    expect(end).toHaveBeenCalledOnce()
    indicator.hide()
    expect(stop).not.toHaveBeenCalled()
  })

  it('clears the tray on disconnect and ignores actions from the previous session', () => {
    state.getLocale.mockReturnValue('en-US')
    const indicator = new DesktopShareIndicator()
    const endPrevious = vi.fn()
    indicator.show({ ...display, mode: 'control' }, endPrevious)
    const [previous] = state.trays
    const stopPrevious = previous.entries.find(entry => entry.label === 'End remote session')!.click!

    const endCurrent = vi.fn()
    indicator.show({ ...display, mode: 'view' }, endCurrent)
    expect(previous.destroy).toHaveBeenCalledOnce()
    stopPrevious()
    expect(endPrevious).not.toHaveBeenCalled()
    expect(endCurrent).not.toHaveBeenCalled()

    const current = state.trays[1]
    indicator.hide()
    indicator.hide()
    indicator.update({ ...display, mode: 'control' })
    expect(current.destroy).toHaveBeenCalledOnce()
    expect(current.setContextMenu).toHaveBeenCalledOnce()
  })
})
