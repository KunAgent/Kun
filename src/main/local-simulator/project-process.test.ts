import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { failedStage, runProjectCommand } from './project-process'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn }))
const options = { cwd: '/fixture/project with spaces', timeout: 100, env: { PATH: '/usr/bin:/bin' } }
const live = () => true
const processFixture = () => {
  const child = Object.assign(new EventEmitter(), { pid: 721, stdout: new PassThrough(), stderr: new PassThrough() })
  spawn.mockReturnValue(child)
  return { child, kill: vi.spyOn(process, 'kill').mockImplementation(() => true) }
}
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); spawn.mockReset() })

describe('bounded project command lifecycle (mock child process)', () => {
  it('runs without a shell, preserves an argv element, and retains a bounded diagnostic tail', async () => {
    const { child, kill } = processFixture()
    const done = runProjectCommand('/usr/bin/fixture-tool', ['project; echo not-a-command'], live, options)
    child.stdout.write(Buffer.alloc(900 * 1024, 'Q'))
    child.stderr.write('provisioning profile missing private-key=abc')
    child.emit('close', 1)
    const result = await done
    expect(result.ok).toBe(false); expect(result.truncated).toBe(true)
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(256 * 1024)
    expect(failedStage('构建', result)).toContain('代码签名或描述文件')
    expect(failedStage('构建', result)).not.toContain('private-key')
    expect(spawn).toHaveBeenCalledExactlyOnceWith('/usr/bin/fixture-tool', ['project; echo not-a-command'], {
      cwd: options.cwd, env: options.env, detached: true, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    })
    expect(kill).not.toHaveBeenCalled()
  })

  it('terminates only the spawned group on timeout', async () => {
    vi.useFakeTimers()
    const { kill } = processFixture()
    const done = runProjectCommand('/usr/bin/fixture-tool', [], live, options)
    await vi.advanceTimersByTimeAsync(100)
    expect(kill.mock.calls).toEqual([[-721, 'SIGTERM']])
    await vi.advanceTimersByTimeAsync(750)
    expect(kill.mock.calls).toEqual([[-721, 'SIGTERM'], [-721, 'SIGKILL']])
    await expect(done).resolves.toMatchObject({ ok: false, reason: 'timeout' })
  })

  it('stops a revoked command and refuses to start an already revoked command', async () => {
    vi.useFakeTimers()
    const { kill } = processFixture()
    let allowed = true
    const done = runProjectCommand('/usr/bin/fixture-tool', [], () => allowed, { ...options, timeout: 5_000 })
    allowed = false
    await vi.advanceTimersByTimeAsync(800)
    await expect(done).resolves.toMatchObject({ ok: false })
    expect(kill.mock.calls).toEqual([[-721, 'SIGTERM'], [-721, 'SIGKILL']])
    await expect(runProjectCommand('/usr/bin/fixture-tool', [], () => false, options)).rejects.toThrow('SIMULATOR_SESSION_ENDED')
    expect(spawn).toHaveBeenCalledOnce()
  })
})
