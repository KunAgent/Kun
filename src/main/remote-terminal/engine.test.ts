import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTerminalEngine, stopBuiltinTerminalEngines } from './engine'
import type { TerminalScreen } from './screen'

const backend = vi.hoisted(() => ({
  loadTerminalScreens: vi.fn(),
  terminalSupported: vi.fn(),
  tmuxExecutable: vi.fn()
}))

vi.mock('./screen', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./screen')>()),
  loadTerminalScreens: backend.loadTerminalScreens
}))

vi.mock('./pty-host', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pty-host')>()),
  terminalSupported: backend.terminalSupported,
  tmuxExecutable: backend.tmuxExecutable
}))

// The real indicator talks to Electron windows; this test only owns backend loading.
vi.mock('./indicator', () => ({
  TerminalActivityIndicator: class {
    show(): void {}
    update(): void {}
    hide(): void {}
  }
}))

const SCOPES = ['personal', 'desktop.view', 'desktop.control'] as const

describe('createTerminalEngine backend loading', () => {
  beforeEach(() => {
    backend.loadTerminalScreens.mockReset().mockResolvedValue({
      fullScreen: true,
      create: (): TerminalScreen => ({
        write: () => {},
        resize: () => {},
        flush: async () => {},
        capture: async () => '',
        serialize: () => '',
        dispose: () => {}
      })
    })
    backend.terminalSupported.mockReset().mockResolvedValue(true)
    backend.tmuxExecutable.mockReset()
  })

  afterEach(async () => {
    await stopBuiltinTerminalEngines().catch(() => {})
    vi.clearAllMocks()
  })

  it('does not load the native PTY or headless emulator at engine creation', () => {
    createTerminalEngine({ invoke: vi.fn(), readWorkspace: vi.fn() })

    expect(backend.loadTerminalScreens).not.toHaveBeenCalled()
    expect(backend.terminalSupported).not.toHaveBeenCalled()
  })

  it('advertises terminals on the first catalog query once readiness is awaited', async () => {
    const service = createTerminalEngine({ invoke: vi.fn(), readWorkspace: vi.fn() })

    expect(backend.loadTerminalScreens).not.toHaveBeenCalled()
    expect(backend.terminalSupported).not.toHaveBeenCalled()

    await service.whenReady()

    expect(service.descriptors([...SCOPES])).toHaveLength(8)
    expect(service.capabilities([...SCOPES])).toEqual(['terminal.v1', 'terminal.standalone.v1', 'terminal.jobs.v1'])
    backend.tmuxExecutable.mockReturnValue('/usr/bin/tmux')
    expect(service.capabilities([...SCOPES])).toContain('terminal.tmux.v1')
    expect(backend.loadTerminalScreens).toHaveBeenCalledTimes(1)
    expect(backend.terminalSupported).toHaveBeenCalledTimes(1)

    // Readiness is memoized: later queries reuse the same probe.
    await service.whenReady()
    expect(backend.terminalSupported).toHaveBeenCalledTimes(1)
  })

  it('stays unadvertised when the backend probe fails', async () => {
    backend.terminalSupported.mockRejectedValue(new Error('missing native build'))
    const service = createTerminalEngine({ invoke: vi.fn(), readWorkspace: vi.fn() })

    await service.whenReady()

    expect(backend.loadTerminalScreens).toHaveBeenCalledTimes(1)
    expect(service.capabilities([...SCOPES])).toEqual([])
    expect(service.descriptors([...SCOPES])).toEqual([])
  })
})
