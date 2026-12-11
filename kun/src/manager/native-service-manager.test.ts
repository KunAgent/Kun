import { afterEach, describe, expect, it, vi } from 'vitest'
import { accessSync, constants, existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isNativeServiceManagerChild, launchServiceManagerProcess } from './manager-launch.js'
import { ensureServiceManager } from './manager-client.js'
import { inspectServiceManager } from './manager-resolution.js'
import { createOwnedServiceManagerSession } from './owned-service-manager-session.js'
import {
  buildNativeServiceManagerLaunch,
  resolveNativeServiceManagerBinary
} from './native-service-manager.js'
import { AttachmentsCapabilityConfig } from '../contracts/capabilities.js'
import { ManagerRemoteAttachmentStore } from './remote-data-stores.js'
import { KUN_VERSION } from '../version.js'
import { KUN_MANAGER_CAPABILITIES } from './manager-capabilities.js'
import { spawnOwnedProcess, stopOwnedProcess } from '../process/owned-process.js'

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const NATIVE_BINARY = process.env.KUN_TEST_NATIVE_MANAGER_BIN ?? join(REPO_ROOT, 'resources', 'native', 'kun-service-manager')
const DIST_MANAGER_ENTRY = join(REPO_ROOT, 'kun', 'dist', 'manager', 'manager-entry.js')
const DIST_SERVE_ENTRY = join(REPO_ROOT, 'kun', 'dist', 'cli', 'serve-entry.js')
const electronBackend = process.env.KUN_TEST_MANAGER_ELECTRON_BIN

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

const hasNativeBuild =
  (process.platform === 'darwin' || process.platform === 'linux') &&
  isExecutable(NATIVE_BINARY) &&
  existsSync(DIST_MANAGER_ENTRY)

async function waitFor<T>(fn: () => Promise<T | null | false>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await new Promise((r) => setTimeout(r, 40))
  }
  throw lastError instanceof Error ? lastError : new Error(`waitFor timed out after ${timeoutMs}ms`)
}

function pidExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const tempDirs: string[] = []
async function makeProfile() {
  const root = await mkdtemp(join(tmpdir(), 'kun-native-mgr-'))
  tempDirs.push(root)
  return {
    root,
    controlDir: join(root, 'control'),
    dataDir: join(root, 'data'),
    settingsPath: join(root, 'settings.json')
  }
}

afterEach(async () => {
  vi.unstubAllEnvs()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('native service manager launch resolution', () => {
  it('stays disabled unless KUN_NATIVE_SERVICE_MANAGER=1 on macOS or Linux', () => {
    expect(resolveNativeServiceManagerBinary({}, 'darwin')).toBeUndefined()
    expect(resolveNativeServiceManagerBinary({
      KUN_NATIVE_SERVICE_MANAGER: '1',
      KUN_NATIVE_SERVICE_MANAGER_BIN: process.execPath
    }, 'win32')).toBeUndefined()
    expect(resolveNativeServiceManagerBinary({
      KUN_NATIVE_SERVICE_MANAGER: '1',
      KUN_NATIVE_SERVICE_MANAGER_BIN: process.execPath
    }, 'darwin')).toBe(process.execPath)
    expect(resolveNativeServiceManagerBinary({
      KUN_NATIVE_SERVICE_MANAGER: '1',
      KUN_NATIVE_SERVICE_MANAGER_BIN: '/nonexistent/kun-service-manager'
    }, 'linux')).toBeUndefined()
  })

  it.each(['native', 'disabled', 'missing', 'override'] as const)(
    'spawns the intended invocation (%s) with the correct Electron environment',
    async (mode) => {
      const profile = await makeProfile()
      const fakeNative = join(profile.root, 'native-gateway')
      await writeFile(fakeNative, [
        '#!/bin/sh',
        'printf "%s\\n" "$0" "${ELECTRON_RUN_AS_NODE-unset}" "$KUN_MANAGER_BACKEND_COMMAND" "$KUN_MANAGER_BACKEND_ARGS_JSON" "$KUN_MANAGER_BACKEND_RUN_AS_NODE"'
      ].join('\n'), { mode: 0o700 })
      vi.stubEnv('KUN_NATIVE_SERVICE_MANAGER', mode === 'disabled' ? '0' : '1')
      vi.stubEnv('KUN_NATIVE_SERVICE_MANAGER_BIN', mode === 'missing' ? join(profile.root, 'absent') : fakeNative)
      vi.stubEnv('ELECTRON_RUN_AS_NODE', mode === 'native' ? '1' : undefined)
      const nodeBackendLaunch = {
        command: process.execPath,
        args: ['-e', 'console.log("backend", process.env.ELECTRON_RUN_AS_NODE)'],
        runAsNode: true
      }
      const { child, logPath } = await launchServiceManagerProcess({
        ...profile, nodeBackendLaunch,
        ...(mode === 'override' ? { launch: {
          command: process.execPath,
          args: ['-e', 'console.log("explicit override")']
        } } : {})
      })
      const usesNativeGateway = mode === 'native' && (process.platform === 'darwin' || process.platform === 'linux')
      child.ref()
      await new Promise<void>((done, reject) => {
        child.once('error', reject)
        child.once('exit', (code) => code === 0 ? done() : reject(new Error(`Exited with ${code}`)))
      })
      expect(isNativeServiceManagerChild(child)).toBe(usesNativeGateway)
      const log = (await readFile(logPath, 'utf8')).replaceAll('\r\n', '\n').trim()
      expect(log).toBe(usesNativeGateway
        ? [fakeNative, 'unset', nodeBackendLaunch.command, JSON.stringify(nodeBackendLaunch.args), '1'].join('\n')
        : mode === 'override' ? 'explicit override' : 'backend 1')
    }
  )

  it('encodes backend launch contract without runAsNode on the native supervisor', () => {
    const launch = buildNativeServiceManagerLaunch({
      binaryPath: '/opt/kun-service-manager',
      backendCommand: '/usr/bin/node',
      backendArgs: ['--max-semi-space-size=8', '/opt/manager-entry.js'],
      backendRunAsNode: true,
      serviceVersion: '0.4.9',
      capabilities: ['shared-data-v1'],
      env: { KUN_MANAGER_BACKEND_IDLE_MS: '5000' }
    })
    expect(launch.command).toBe('/opt/kun-service-manager')
    expect(launch.args).toEqual([])
    expect(launch.runAsNode).toBe(false)
    expect(launch.nativeGateway).toBe(true)
    expect(launch.env).toEqual({
      KUN_MANAGER_BACKEND_COMMAND: '/usr/bin/node',
      KUN_MANAGER_BACKEND_ARGS_JSON: JSON.stringify(['--max-semi-space-size=8', '/opt/manager-entry.js']),
      KUN_MANAGER_BACKEND_RUN_AS_NODE: '1',
      KUN_MANAGER_SERVICE_VERSION: '0.4.9',
      KUN_MANAGER_CAPABILITIES_JSON: JSON.stringify(['shared-data-v1']),
      KUN_MANAGER_BACKEND_IDLE_MS: '5000'
    })
  })
})

describe.skipIf(!hasNativeBuild)('native Rust service manager gateway integration', () => {
  it('does not retain an awake backend when the child exits immediately after READY', async () => {
    const profile = await makeProfile()
    const launch = buildNativeServiceManagerLaunch({
      binaryPath: NATIVE_BINARY,
      backendCommand: process.execPath,
      backendArgs: ['-e', 'process.stdout.write(\'KUN_MANAGER_READY {"baseUrl":"http://127.0.0.1:1"}\\n\', () => process.exit(0))'],
      backendRunAsNode: false,
      serviceVersion: KUN_VERSION,
      capabilities: KUN_MANAGER_CAPABILITIES,
      env: { KUN_MANAGER_BACKEND_IDLE_MS: '0' }
    })
    const { child } = await launchServiceManagerProcess({ ...profile, launch })
    const closed = new Promise<void>((done) => child.once('close', () => done()))
    try {
      const { discovery } = await waitFor(async () => {
        const result = await inspectServiceManager(profile.controlDir)
        return result.state === 'ready' ? result : null
      })
      if (process.platform === 'darwin') {
        const executable = execFileSync('ps', ['-ww', '-p', String(discovery.pid), '-o', 'comm='], { encoding: 'utf8' }).trim()
        expect(executable).toMatch(/\/kun-service-manager$/u)
      }
      const headers = { authorization: `Bearer ${discovery.managerToken}` }
      const wake = () => fetch(`${discovery.baseUrl}/v1/documents/client-state`, { headers })
      for (let attempt = 0; attempt < 4; attempt++) {
        const response = await wake()
        expect([502, 503]).toContain(response.status)
        await response.body?.cancel()
        await waitFor(async () => {
          const status = await fetch(`${discovery.baseUrl}/v1/manager/status`, { headers })
          const body = await status.json() as { gateway: { backendState: string } }
          return body.gateway.backendState === 'sleeping'
        }, 2_000)
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
      await closed
    }
  }, 15_000)

  it('starts sleeping, wakes on demand, streams binary frames, respects live slots, and exits Node when idle', async () => {
    const profile = await makeProfile()
    const baseLaunch = buildNativeServiceManagerLaunch({
      binaryPath: NATIVE_BINARY,
      backendCommand: electronBackend ?? process.execPath,
      backendArgs: ['--max-semi-space-size=8', DIST_MANAGER_ENTRY],
      backendRunAsNode: Boolean(electronBackend),
      serviceVersion: KUN_VERSION,
      capabilities: KUN_MANAGER_CAPABILITIES,
      env: { KUN_MANAGER_BACKEND_IDLE_MS: '250' }
    })
    const launched = await launchServiceManagerProcess({
      ...profile,
      launch: {
        ...baseLaunch,
        env: {
          ...baseLaunch.env,
          KUN_APP_SESSION_OWNER: '',
          KUN_APP_SESSION_RESERVATION: ''
        }
      }
    })
    const gatewayPid = launched.child.pid!
    try {
      const inspected = await waitFor(async () => {
        const res = await inspectServiceManager(profile.controlDir)
        return res.state === 'ready' ? res : null
      })
      const { baseUrl, managerToken, instanceId } = inspected.discovery
      expect(inspected.discovery.pid).toBe(gatewayPid)
      const auth = { authorization: `Bearer ${managerToken}` }

      const readStatus = async () => {
        const res = await fetch(`${baseUrl}/v1/manager/status`, { headers: auth })
        expect(res.status).toBe(200)
        return res.json() as Promise<{
          pid: number
          gateway: { mode: string; backendState: string; backendPid: number | null; gatewayRssBytes: number }
        }>
      }

      const initialStatus = await readStatus()
      expect(initialStatus.pid).toBe(gatewayPid)
      expect(initialStatus.gateway.mode).toBe('native')
      expect(initialStatus.gateway.backendState).toBe('sleeping')
      expect(initialStatus.gateway.backendPid).toBeNull()
      expect(initialStatus.gateway.gatewayRssBytes).toBeGreaterThan(0)

      // Unauthorized probe must be rejected in Rust without waking Node.
      const unauth = await fetch(`${baseUrl}/v1/data/thread/listThreads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ value: {} })
      })
      expect(unauth.status).toBe(401)
      expect((await readStatus()).gateway.backendState).toBe('sleeping')

      // Authorized write wakes backend and persists data.
      const docWrite = await fetch(`${baseUrl}/v1/documents/client-state`, {
        method: 'PUT',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedRevision: 0, value: JSON.stringify({ theme: 'dark' }) })
      })
      expect(docWrite.status).toBe(200)

      const awakeStatus = await readStatus()
      expect(awakeStatus.pid).toBe(gatewayPid)
      expect(awakeStatus.gateway.backendState).toBe('awake')
      const firstBackendPid = awakeStatus.gateway.backendPid!
      expect(firstBackendPid).toBeGreaterThan(0)
      expect(firstBackendPid).not.toBe(gatewayPid)

      // /health continues reporting the gateway PID while backend is awake.
      const awakeHealth = await fetch(`${baseUrl}/health`).then((r) => r.json()) as { pid: number }
      expect(awakeHealth.pid).toBe(gatewayPid)

      // Streaming binary attachment framing round-trips intact through the proxy.
      const payload = Buffer.from([0, 1, 2, 127, 128, 254, 255, 42])
      const attachments = new ManagerRemoteAttachmentStore(
        { discovery: inspected.discovery },
        AttachmentsCapabilityConfig.parse({})
      )
      const created = await attachments.create({
        name: 'sample.txt',
        mimeType: 'text/plain',
        workspace: profile.root,
        data: payload
      })
      const loaded = await attachments.resolveContent(created.id, { workspace: profile.root })
      expect(Buffer.compare(loaded.data, payload)).toBe(0)

      // Hold a live runtime registration and verify Node stays awake past idle timeout.
      const runtimeInstanceId = 'rt-native-hold-1'
      const reg = await fetch(`${baseUrl}/v1/runtimes/production/register`, {
        method: 'PUT',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({
          flavor: 'production',
          instanceId: runtimeInstanceId,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          host: '127.0.0.1',
          port: 49999,
          baseUrl: 'http://127.0.0.1:49999',
          runtimeToken: 'tok-test',
          clientOwnerKind: 'gui'
        })
      })
      expect(reg.status).toBe(200)
      await new Promise((r) => setTimeout(r, 450))
      expect((await readStatus()).gateway.backendState).toBe('awake')

      // Unregister slot and wait for the backend Node process to scale down to zero.
      const unreg = await fetch(`${baseUrl}/v1/runtimes/production/${runtimeInstanceId}`, {
        method: 'DELETE',
        headers: auth
      })
      expect(unreg.status).toBe(200)
      await waitFor(async () => (await readStatus()).gateway.backendState === 'sleeping')
      expect(pidExists(firstBackendPid)).toBe(false)

      // Next read transparently re-wakes Node with previously saved state intact.
      const docRead = await fetch(`${baseUrl}/v1/documents/client-state`, { headers: auth })
      expect(docRead.status).toBe(200)
      const docJson = await docRead.json() as { snapshot: { value: string } }
      expect(docJson.snapshot.value).toBe(JSON.stringify({ theme: 'dark' }))
      await waitFor(async () => (await readStatus()).gateway.backendState === 'sleeping')

      // Retiring while sleeping removes discovery cleanly and exits without leaving a child.
      const retire = await fetch(`${baseUrl}/v1/manager/retire-idle`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ instanceId })
      })
      expect(retire.status).toBe(200)
      await waitFor(async () => !pidExists(gatewayPid))
      expect(existsSync(join(profile.controlDir, 'manager.json'))).toBe(false)
    } finally {
      if (pidExists(gatewayPid)) {
        try { process.kill(gatewayPid, 'SIGTERM') } catch { /* exited */ }
        await waitFor(async () => !pidExists(gatewayPid), 5_000).catch(() => {
          try { process.kill(gatewayPid, 'SIGKILL') } catch { /* exited */ }
        })
      }
    }
  }, 30_000)

  it('bootstraps a detached native gateway with the GUI Node launch', async () => {
    const profile = await makeProfile()
    vi.stubEnv('KUN_NATIVE_SERVICE_MANAGER', '1')
    vi.stubEnv('KUN_NATIVE_SERVICE_MANAGER_BIN', NATIVE_BINARY)
    const checkRunAsNode = join(profile.root, 'check-run-as-node.mjs')
    await writeFile(checkRunAsNode, `
      if (process.env.ELECTRON_RUN_AS_NODE !== '1') throw new Error('Missing backend Electron flag');
    `)
    const { discovery } = await ensureServiceManager({
      ...profile,
      flavor: 'production',
      nodeBackendLaunch: {
        command: electronBackend ?? process.execPath,
        args: ['--max-semi-space-size=8', '--import', checkRunAsNode, DIST_MANAGER_ENTRY],
        runAsNode: true
      }
    })
    const headers = { authorization: `Bearer ${discovery.managerToken}` }
    try {
      const data = await fetch(`${discovery.baseUrl}/v1/documents/client-state`, { headers })
      expect(data.status).toBe(200)
      await data.body?.cancel()
      const status = await fetch(`${discovery.baseUrl}/v1/manager/status`, { headers })
      expect(await status.json()).toMatchObject({ pid: discovery.pid, gateway: { mode: 'native' } })
      const shutdown = await fetch(`${discovery.baseUrl}/v1/manager/shutdown`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ instanceId: discovery.instanceId })
      })
      expect(shutdown.status).toBe(200)
      await waitFor(async () => !pidExists(discovery.pid), 5_000)
    } finally {
      if (pidExists(discovery.pid)) {
        try { process.kill(discovery.pid, 'SIGTERM') } catch { /* exited */ }
        await waitFor(async () => !pidExists(discovery.pid), 5_000)
      }
    }
  }, 30_000)

  it.skipIf(!existsSync(DIST_SERVE_ENTRY))('runs the standalone GUI Runtime against an owned native gateway and closes both', async () => {
    const profile = await makeProfile()
    const session = createOwnedServiceManagerSession({ ownerKind: 'gui' })
    vi.stubEnv('KUN_NATIVE_SERVICE_MANAGER', '1')
    vi.stubEnv('KUN_NATIVE_SERVICE_MANAGER_BIN', NATIVE_BINARY)
    const command = electronBackend ?? process.execPath
    try {
      const { discovery } = await session.ensure({
        ...profile,
        flavor: 'production',
        nodeBackendLaunch: {
          command, args: ['--max-semi-space-size=8', DIST_MANAGER_ENTRY], runAsNode: Boolean(electronBackend)
        }
      })
      expect(isNativeServiceManagerChild(session.current()!.child)).toBe(true)
      const runtime = await spawnOwnedProcess(command, [DIST_SERVE_ENTRY, 'serve', '--port', '0', '--data-dir', profile.dataDir], {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: electronBackend ? '1' : undefined,
          KUN_MANAGER_CONTROL_DIR: profile.controlDir,
          KUN_MANAGER_BASE_URL: discovery.baseUrl,
          KUN_MANAGER_INSTANCE_ID: discovery.instanceId,
          KUN_MANAGER_TOKEN: discovery.managerToken,
          KUN_APP_SESSION_OWNER: JSON.stringify(discovery.appOwner),
          KUN_MCP_CONFIG_PATH: join(profile.root, 'mcp.json'),
          KUN_RUNTIME_DISCOVERY_DIR: join(profile.root, 'runtime'),
          KUN_RUNTIME_FLAVOR: 'production',
          KUN_RUNTIME_LAUNCH_MODE: 'gui',
          KUN_RUNTIME_CLIENT_OWNER_KIND: 'gui',
          KUN_RUNTIME_TOKEN: 'native-test-runtime-token'
        }
      })
      let stdout = ''
      let stderr = ''
      runtime.stdout?.on('data', (chunk) => { stdout += String(chunk) })
      runtime.stderr?.on('data', (chunk) => { stderr += String(chunk) })
      const closed = new Promise<number | null>((done) => runtime.once('close', done))
      try {
        const line = await waitFor(async () => stdout.split('\n').find((line) => line.startsWith('KUN_READY ')) ?? null, 15_000)
        const ready = JSON.parse(line.slice('KUN_READY '.length)) as { host: string; port: number }
        const health = await fetch(`http://${ready.host}:${ready.port}/health`)
        expect(health.status).toBe(200)
        await health.body?.cancel()
        const status = await fetch(`${discovery.baseUrl}/v1/manager/status`, {
          headers: { authorization: `Bearer ${discovery.managerToken}` }
        })
        expect(await status.json()).toMatchObject({
          pid: discovery.pid, gateway: { mode: 'native' },
          slots: expect.arrayContaining([expect.objectContaining({ registration: expect.objectContaining({ pid: runtime.pid }) })])
        })
        runtime.send({ type: 'kun-runtime-stop' })
        await waitFor(async () => runtime.exitCode !== null || runtime.signalCode !== null, 10_000)
        expect(await closed).toBe(0)
      } catch (error) {
        throw new Error(`${String(error)}\nRuntime log: ${stderr}`, { cause: error })
      } finally {
        await stopOwnedProcess(runtime, { graceMs: 0 })
      }
      await session.close()
      expect(pidExists(discovery.pid)).toBe(false)
      expect(existsSync(join(profile.controlDir, 'manager.json'))).toBe(false)
    } finally {
      await session.close()
    }
  }, 45_000)

  it('completes owned GUI IPC handshake, enforces owner shutdown control, wakes and idles cleanly', async () => {
    const profile = await makeProfile()
    const session = createOwnedServiceManagerSession({ ownerKind: 'gui' })
    try {
      const connection = await session.ensure({
        ...profile,
        flavor: 'production',
        launch: buildNativeServiceManagerLaunch({
          binaryPath: NATIVE_BINARY,
          backendCommand: electronBackend ?? process.execPath,
          backendArgs: ['--max-semi-space-size=8', DIST_MANAGER_ENTRY],
          backendRunAsNode: Boolean(electronBackend),
          serviceVersion: KUN_VERSION,
          capabilities: KUN_MANAGER_CAPABILITIES,
          env: { KUN_MANAGER_BACKEND_IDLE_MS: '250' }
        })
      })
      const { baseUrl, managerToken, instanceId } = connection.discovery
      const auth = { authorization: `Bearer ${managerToken}` }

      const readState = async () => {
        const res = await fetch(`${baseUrl}/v1/manager/status`, { headers: auth })
        const body = await res.json() as { gateway: { backendState: string; backendPid: number | null } }
        return body.gateway
      }

      expect((await readState()).backendState).toBe('sleeping')

      // Owned Manager rejects HTTP shutdown without waking Node.
      const shutdownRes = await fetch(`${baseUrl}/v1/manager/shutdown`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ instanceId })
      })
      expect(shutdownRes.status).toBe(403)
      expect((await readState()).backendState).toBe('sleeping')

      // Hosted runtime stop while sleeping responds immediately over IPC without waking Node.
      const child = session.current()!.child
      const stoppedReply = await new Promise<{ type: string; requestId: number }>((resolveReply, rejectReply) => {
        const timer = setTimeout(() => rejectReply(new Error('IPC stop reply timed out')), 3_000)
        const onMsg = (msg: unknown) => {
          if (msg && typeof msg === 'object' && (msg as { requestId?: number }).requestId === 99) {
            clearTimeout(timer)
            child.removeListener('message', onMsg)
            resolveReply(msg as { type: string; requestId: number })
          }
        }
        child.on('message', onMsg)
        child.send({ type: 'kun-hosted-runtime-stop', requestId: 99, timeoutMs: 1_000 })
      })
      expect(stoppedReply.type).toBe('kun-hosted-runtime-stopped')
      expect((await readState()).backendState).toBe('sleeping')

      // Authorized data read wakes owned backend (passing reservation IPC check), then sleeps again.
      const listRes = await fetch(`${baseUrl}/v1/data/history-reference-reservations`, {
        method: 'POST',
        headers: auth
      })
      expect(listRes.status).toBe(200)
      const awake = await readState()
      expect(awake.backendState).toBe('awake')
      const backendPid = awake.backendPid!
      await waitFor(async () => (await readState()).backendState === 'sleeping')
      expect(pidExists(backendPid)).toBe(false)
    } finally {
      await session.close({ deadline: Date.now() + 10_000 })
    }
  }, 30_000)
})
