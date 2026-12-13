import { build } from 'esbuild'
import { cp, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { acquireAppSessionReservation, OrphanedAppSessionError } from './app-session-reservation.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createOwnedServiceManagerSession, type OwnedServiceManagerSession } from './owned-service-manager-session.js'
import { managerDiscoveryPath, readManagerDiscovery } from './manager-discovery.js'
import { runtimeProcessIdentity, runtimeProcessIsAlive } from '../server/runtime-process-identity.js'
import { resumeOwnedProcessAdmission, shutdownOwnedProcesses } from '../process/owned-process.js'
import { bindRuntimeManagerDataPlane, connectInjectedServiceManager } from './owned-manager-binding.js'
import { launchServiceManagerProcess, type ManagerLaunchOverride } from './manager-launch.js'
import { runManagerRetireCommand } from '../cli/manager-retire.js'
import { configureManagerAtomicJsonClient } from '../extensions/atomic-json.js'
import { windowsStartupDirectory } from '../process/windows-startup-native.js'
import { HistoryReferenceStore } from '../history/history-reference-store.js'

const roots: string[] = []
const sessions: OwnedServiceManagerSession[] = []
let bundleRoot: string
let managerEntry: string
let sessionEntry: string
let processEntry: string
const parents: ChildProcess[] = []

beforeAll(async () => {
  bundleRoot = await realpath(await mkdtemp(join(tmpdir(), 'kun-owned-manager-entry-')))
  managerEntry = join(bundleRoot, 'process', 'manager-entry.mjs')
  sessionEntry = join(bundleRoot, 'process', 'owned-session.mjs')
  processEntry = join(bundleRoot, 'process', 'owned-process.mjs')
  // Bundled fixtures must carry the same verified native layout as dist/process.
  if (process.platform === 'win32') {
    await cp(windowsStartupDirectory(), join(bundleRoot, 'native', `win32-${process.arch}`), { recursive: true })
  }
  await symlink(resolve(import.meta.dirname, '../../node_modules'), join(bundleRoot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  await build({ entryPoints: [resolve(import.meta.dirname, 'manager-entry.ts')], outfile: managerEntry,
    bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent' })
  await build({ entryPoints: [resolve(import.meta.dirname, '../process/owned-process.ts')], outfile: processEntry,
    bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent' })
  await build({ entryPoints: [resolve(import.meta.dirname, 'owned-service-manager-session.ts')], outfile: sessionEntry,
    bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent' })
}, 30_000)

afterEach(async (context) => {
  if (context.task.result?.state === 'fail') {
    for (const root of roots) {
      console.error(await readFile(join(root, 'control', 'manager.log'), 'utf8').catch(() => ''))
      console.error(await readFile(join(root, 'runtime-fixture.log'), 'utf8').catch(() => ''))
    }
  }
  for (const child of parents.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  await Promise.allSettled(sessions.map((session) => session.close({ deadline: Date.now() + 5_000 })))
  await shutdownOwnedProcesses({ graceMs: 0, timeoutMs: 5_000 })
  await Promise.allSettled(sessions.splice(0).map((session) => session.close({ deadline: Date.now() + 1_000 })))
  resumeOwnedProcessAdmission()
  const deadline = Date.now() + 30_000
  for (const root of roots) {
    const record = await readManagerDiscovery(join(root, 'control')).catch(() => null)
    while (record && runtimeProcessIsAlive(record.pid, record) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    if (record && runtimeProcessIsAlive(record.pid, record)) throw new Error('Isolated test Manager failed to exit; retaining its fixture directory')
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
}, 35_000)
afterAll(async () => { await rm(bundleRoot, { recursive: true, force: true }) })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'kun-owned-manager-'))
  roots.push(root)
  const session = createOwnedServiceManagerSession({ ownerKind: 'gui' })
  sessions.push(session)
  return { session, input: { flavor: 'production' as const, dataDir: join(root, 'data'),
    controlDir: join(root, 'control'), settingsPath: join(root, 'settings.json'), timeoutMs: 10_000,
    launch: { command: process.execPath, args: [managerEntry], runAsNode: false } } }
}

/** Spawn a detached ownerless Manager, like daemons left behind by older builds. */
async function spawnLegacyManager(
  input: Parameters<typeof launchServiceManagerProcess>[0] & { launch: ManagerLaunchOverride }
) {
  const { child } = await launchServiceManagerProcess({ ...input,
    launch: { ...input.launch, env: { KUN_APP_SESSION_OWNER: '', KUN_APP_SESSION_RESERVATION: '' } } })
  parents.push(child)
  const deadline = Date.now() + 10_000
  let legacy = await readManagerDiscovery(input.controlDir)
  while (!legacy && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25))
    legacy = await readManagerDiscovery(input.controlDir)
  }
  expect(legacy).not.toBeNull()
  return legacy!
}

/** Simulate an older build by dropping one capability from this baseUrl's /health only. */
function stripHealthCapability(baseUrl: string, capability: string, overlay: Record<string, unknown> = {}): typeof fetch {
  return (async (target: string | URL | Request, init?: RequestInit) => {
    const href = typeof target === 'string' ? target : target instanceof URL ? target.href : target.url
    const response = await fetch(target, init)
    if (!response.ok || !href.startsWith(baseUrl) || new URL(href).pathname !== '/health') return response
    const body = await response.json() as { capabilities?: string[] }
    return Response.json({
      ...body,
      ...overlay,
      capabilities: (body.capabilities ?? []).filter((value) => value !== capability)
    })
  }) as typeof fetch
}

function sessionOwner(pid: number, identity: string, startedAt = '2000-01-01T00:00:00.000Z') {
  return {
    ownerSessionId: `owner-${pid}`,
    ownerKind: 'gui' as const,
    ownerPid: pid,
    ownerStartedAt: startedAt,
    ownerProcessIdentity: identity,
    generation: 1
  }
}

describe('owned Service Manager real process lifecycle', () => {
  it('reopens a crashed desktop profile with a recorded leftover before launching a real Manager', async () => {
    const { session, input } = await fixture()
    const previous = await acquireAppSessionReservation({ ...input, owner: sessionOwner(4_000_000, 'exited') })
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
    parents.push(child)
    await once(child, 'spawn')
    await previous.recordProcess({ pid: child.pid!, instanceId: 'manager-1' })
    await writeFile(input.settingsPath, JSON.stringify({ preserved: 'original' }))
    const other = createOwnedServiceManagerSession({ ownerKind: 'tui' })
    sessions.push(other)
    await expect(other.ensure(input)).rejects.toBeInstanceOf(OrphanedAppSessionError)
    expect(runtimeProcessIsAlive(child.pid!)).toBe(true)
    const manager = await session.ensure(input)
    expect(runtimeProcessIsAlive(child.pid!)).toBe(false)
    expect(manager.discovery.appOwner?.ownerSessionId).toBe(session.ownerSessionId)
    expect((await fetch(`${manager.discovery.baseUrl}/health`)).ok).toBe(true)
    expect(JSON.parse(await readFile(input.settingsPath, 'utf8'))).toMatchObject({ preserved: 'original' })
  }, 20_000)

  it('stops the actual Manager process and listener, then reopens the original data', async () => {
    const { session, input } = await fixture()
    const first = await session.ensure(input)
    const discovery = first.discovery
    const headers = { authorization: `Bearer ${discovery.managerToken}`, 'content-type': 'application/json' }
    await expect(fetch(`${discovery.baseUrl}/v1/documents/settings`, { method: 'PUT', headers,
      body: JSON.stringify({ expectedRevision: 0, value: JSON.stringify({ preserved: 'history' }) }) })).resolves.toMatchObject({ ok: true })
    await session.stop()
    expect(runtimeProcessIsAlive(discovery.pid, discovery)).toBe(false)
    await expect(fetch(`${discovery.baseUrl}/health`)).rejects.toThrow()
    expect(await readManagerDiscovery(input.controlDir)).toBeNull()
    const next = await session.ensure(input)
    expect(next.discovery.appOwner?.ownerSessionId).toBe(discovery.appOwner?.ownerSessionId)
    expect(next.discovery.appOwner?.generation).toBeGreaterThan(discovery.appOwner!.generation)
    expect(next.discovery.instanceId).not.toBe(discovery.instanceId)
    expect(JSON.parse(await readFile(input.settingsPath, 'utf8'))).toMatchObject({ preserved: 'history' })
  }, 20_000)

  it('requires private owner control and rejects a wrong Runtime generation', async () => {
    const { session, input } = await fixture()
    const manager = await session.ensure(input)
    const { discovery } = manager
    const response = await fetch(`${discovery.baseUrl}/v1/manager/shutdown`, {
      method: 'POST', headers: { authorization: `Bearer ${discovery.managerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ instanceId: discovery.instanceId })
    })
    expect(response.status).toBe(403)
    expect(runtimeProcessIsAlive(discovery.pid, discovery)).toBe(true)
    await expect(connectInjectedServiceManager({ owner: { ...discovery.appOwner!, generation: 999 }, dataDir: input.dataDir,
      env: { KUN_MANAGER_CONTROL_DIR: input.controlDir, KUN_MANAGER_BASE_URL: discovery.baseUrl,
        KUN_MANAGER_INSTANCE_ID: discovery.instanceId, KUN_MANAGER_TOKEN: discovery.managerToken } }))
      .rejects.toThrow('generation')
  }, 20_000)

  it('constructs Manager-backed Runtime history stores when the configured data directory is a symlink', async () => {
    const { session, input } = await fixture()
    const manager = await session.ensure(input)
    const alias = `${input.dataDir}-alias`
    await symlink(manager.discovery.dataDir, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const options = { dataDir: alias }
    const env = { KUN_MANAGER_CONTROL_DIR: input.controlDir, KUN_MANAGER_BASE_URL: manager.discovery.baseUrl,
      KUN_MANAGER_INSTANCE_ID: manager.discovery.instanceId, KUN_MANAGER_TOKEN: manager.discovery.managerToken }
    const binding = await connectInjectedServiceManager({ owner: manager.discovery.appOwner!, dataDir: alias, env })
    bindRuntimeManagerDataPlane(options, binding, env)
    configureManagerAtomicJsonClient({ baseUrl: binding.discovery.baseUrl, token: binding.discovery.managerToken,
      dataDir: binding.discovery.dataDir })
    try {
      const history = new HistoryReferenceStore(options.dataDir)
      await expect(history.get('unwritten-history-reference')).resolves.toBeNull()
      expect(history.directory).toBe(join(binding.discovery.dataDir, 'history-references'))
    } finally { configureManagerAtomicJsonClient(null) }
  }, 20_000)

  it('keeps the session reservation between Manager generations', async () => {
    const { session, input } = await fixture()
    await session.ensure(input)
    await session.stop()
    const foreign = createOwnedServiceManagerSession({ ownerKind: 'tui' })
    sessions.push(foreign)
    await expect(foreign.ensure({ ...input, flavor: 'development', controlDir: `${input.controlDir}-other` }))
      .rejects.toThrow('already owned')
    await session.close()
    await expect(foreign.ensure(input)).resolves.toHaveProperty('discovery.appOwner.ownerKind', 'tui')
  }, 20_000)

  it('cancels pending readiness and reaps its exact process before close resolves', async () => {
    const { session, input } = await fixture()
    const started = session.ensure({ ...input, timeoutMs: 30_000,
      launch: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], runAsNode: false } })
    const result = started.catch((error: unknown) => error)
    await new Promise((resolve) => setTimeout(resolve, 150))
    const before = Date.now()
    await session.close({ deadline: before + 3_000 })
    expect(Date.now() - before).toBeLessThan(3_000)
    expect(await result).toBeInstanceOf(Error)
    expect(await readManagerDiscovery(input.controlDir)).toBeNull()
    await expect(session.ensure(input)).rejects.toThrow('stopping')
  }, 10_000)

  it('keeps Manager writable until a Runtime finishes after its application owner is killed', async () => {
    const { session, input } = await fixture()
    const fixturePath = join(bundleRoot, 'owner-fixture.mjs')
    await writeFile(fixturePath, `
import { spawnOwnedProcess } from ${JSON.stringify(pathToFileURL(processEntry).href)};
import { openSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { createOwnedServiceManagerSession } from ${JSON.stringify(pathToFileURL(sessionEntry).href)};
const input = JSON.parse(process.env.KUN_LIFECYCLE_TEST_INPUT);
const session = createOwnedServiceManagerSession({ ownerKind: 'gui' });
const manager = await session.ensure(input);
const runtimeLog = openSync(join(input.dataDir, '..', 'runtime-fixture.log'), 'a');
const runtime = await spawnOwnedProcess(process.execPath, ['-e', ${JSON.stringify(`
const http = require('node:http');
const manager = JSON.parse(process.env.KUN_LIFECYCLE_TEST_MANAGER);
let closing = false;
console.error('Runtime fixture started', process.pid);
process.on('exit', (code) => console.error('Runtime fixture exit', code));
const server = http.createServer((request, response) => {
  response.end('{}');
  if (request.url !== '/v1/runtime/shutdown') return;
  close();
});
function close() {
  if (closing) return;
  closing = true;
  console.error('Runtime fixture closing');
  setTimeout(async () => {
    const result = await fetch(manager.baseUrl + '/v1/documents/settings', {
      method: 'PUT', headers: { authorization: 'Bearer ' + manager.managerToken, 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 0, value: JSON.stringify({ preserved: 'last-runtime-write' }) })
    });
    console.error('Runtime final write response', result.status, await result.text());
    server.close(() => process.exit(result.ok ? 0 : 71));
  }, 200);
}
process.on('disconnect', close);
process.on('SIGTERM', close);
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
`)}], { ownerLossGraceMs: 5_000, stdio: ['ignore', runtimeLog, runtimeLog, 'ipc'], env: { ...process.env, KUN_LIFECYCLE_TEST_MANAGER: JSON.stringify(manager.discovery) } });
closeSync(runtimeLog);
const ready = await new Promise((resolve, reject) => { runtime.once('message', resolve); runtime.once('error', reject); });
const registration = { flavor: 'production', instanceId: 'test-runtime', pid: runtime.pid,
  startedAt: new Date().toISOString(), host: '127.0.0.1', port: ready.port,
  baseUrl: 'http://127.0.0.1:' + ready.port, runtimeToken: 'test-token', appOwner: manager.discovery.appOwner };
const response = await fetch(manager.discovery.baseUrl + '/v1/runtimes/production/register', {
  method: 'PUT', headers: { authorization: 'Bearer ' + manager.discovery.managerToken, 'content-type': 'application/json' },
  body: JSON.stringify(registration)
});
if (!response.ok) throw new Error('Runtime registration failed ' + response.status);
process.send({ manager: manager.discovery, runtime: registration });
setInterval(() => {}, 1000);
`)
    const parent = spawn(process.execPath, [fixturePath], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...process.env, KUN_LIFECYCLE_TEST_INPUT: JSON.stringify(input) }
    })
    parents.push(parent)
    const records = await new Promise<{ manager: { pid: number; startedAt: string; baseUrl: string }; runtime: { pid: number; startedAt: string } }>((accept, reject) => {
      let stderr = ''
      const onData = (data: Buffer) => { stderr = (stderr + String(data)).slice(-8_192) }
      const cleanup = () => {
        clearTimeout(timeout)
        parent.removeListener('message', onMessage)
        parent.removeListener('error', onError)
        parent.removeListener('close', onClose)
        parent.stderr?.removeListener('data', onData)
      }
      const onMessage = (value: unknown) => { cleanup(); accept(value as never) }
      const onError = (error: Error) => { cleanup(); reject(error) }
      const onClose = (code: number | null, signal: NodeJS.Signals | null) => {
        cleanup()
        reject(new Error(`Owner fixture exited before readiness (code=${code}, signal=${signal}): ${stderr}`))
      }
      const timeout = setTimeout(() => {
        cleanup()
        reject(new Error(`Owner fixture readiness timed out: ${stderr}`))
      }, 8_000)
      parent.once('message', onMessage)
      parent.once('error', onError)
      parent.once('close', onClose)
      parent.stderr?.on('data', onData)
    })
    parent.kill('SIGKILL')
    const deadline = Date.now() + 5_000
    while (runtimeProcessIsAlive(records.manager.pid, records.manager) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(runtimeProcessIsAlive(records.runtime.pid, records.runtime)).toBe(false)
    expect(runtimeProcessIsAlive(records.manager.pid, records.manager)).toBe(false)
    await expect(fetch(`${records.manager.baseUrl}/health`)).rejects.toThrow()
    expect(JSON.parse(await readFile(input.settingsPath, 'utf8'))).toMatchObject({ preserved: 'last-runtime-write' })
    await expect(session.ensure(input)).resolves.toHaveProperty('discovery.appOwner.ownerSessionId', session.ownerSessionId)
  }, 20_000)

  it('deduplicates co-hosted Runtime participants and exits promptly on owner kill without self-waiting', async () => {
    const { session, input } = await fixture()
    const fixturePath = join(bundleRoot, 'cohosted-owner-fixture.mjs')
    await writeFile(fixturePath, `
import { createOwnedServiceManagerSession } from ${JSON.stringify(pathToFileURL(sessionEntry).href)};
const input = JSON.parse(process.env.KUN_LIFECYCLE_TEST_INPUT);
const session = createOwnedServiceManagerSession({ ownerKind: 'gui' });
const manager = await session.ensure(input);
const registration = {
  flavor: 'production', instanceId: 'cohosted-runtime-test', pid: manager.discovery.pid,
  startedAt: new Date().toISOString(), host: '127.0.0.1', port: 18998,
  baseUrl: 'http://127.0.0.1:18998', runtimeToken: 'test-token', appOwner: manager.discovery.appOwner
};
const response = await fetch(manager.discovery.baseUrl + '/v1/runtimes/production/register', {
  method: 'PUT', headers: { authorization: 'Bearer ' + manager.discovery.managerToken, 'content-type': 'application/json' },
  body: JSON.stringify(registration)
});
if (!response.ok) throw new Error('Co-hosted registration failed ' + response.status + ': ' + await response.text());
process.send({ manager: manager.discovery });
setInterval(() => {}, 1000);
`)
    const parent = spawn(process.execPath, [fixturePath], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...process.env, KUN_LIFECYCLE_TEST_INPUT: JSON.stringify(input) }
    })
    parents.push(parent)
    const { manager } = await new Promise<{ manager: { pid: number; startedAt: string } }>((accept, reject) => {
      let stderr = ''
      parent.stderr?.on('data', (data: Buffer) => { stderr = (stderr + String(data)).slice(-8_192) })
      const timeout = setTimeout(() => reject(new Error(`Co-hosted fixture timed out: ${stderr}`)), 8_000)
      parent.once('message', (value) => { clearTimeout(timeout); accept(value as never) })
      parent.once('error', (error) => { clearTimeout(timeout); reject(error) })
      parent.once('close', (code, signal) => { clearTimeout(timeout); reject(new Error(`Co-hosted fixture exited (${code}/${signal}): ${stderr}`)) })
    })
    for (const claim of [join(input.dataDir, '.app-session'), join(input.controlDir, '.app-session'), `${input.settingsPath}.kun-app-session`]) {
      const files = (await readdir(claim)).filter((name) => name.startsWith('process-')).sort()
      expect(files).toEqual(['process-manager-1.json'])
    }
    const killedAt = Date.now()
    parent.kill('SIGKILL')
    const deadline = killedAt + 5_000
    while (runtimeProcessIsAlive(manager.pid, manager) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(runtimeProcessIsAlive(manager.pid, manager)).toBe(false)
    expect(Date.now() - killedAt).toBeLessThan(5_000)
    await expect(session.ensure(input)).resolves.toHaveProperty('discovery.appOwner.ownerSessionId', session.ownerSessionId)
  }, 20_000)

  it('offers explicit authenticated retirement for an idle legacy daemon without touching owned Managers', async () => {
    const { session, input } = await fixture()
    const legacy = await spawnLegacyManager(input)
    const output: string[] = []
    const io = { stdout: { write: (value: string) => output.push(value) },
      stderr: { write: (value: string) => output.push(value) },
      env: { KUN_MANAGER_CONTROL_DIR: input.controlDir, KUN_MANAGER_SETTINGS_PATH: input.settingsPath } }
    expect(await runManagerRetireCommand(['retire', '--data-dir', input.dataDir], io)).toBe(0)
    expect(runtimeProcessIsAlive(legacy.pid, legacy)).toBe(false)
    expect(output.join('')).toContain('Existing data is preserved')
    const owned = await session.ensure(input)
    expect(await runManagerRetireCommand(['retire', '--data-dir', input.dataDir], io)).toBe(70)
    expect(runtimeProcessIsAlive(owned.discovery.pid, owned.discovery)).toBe(true)
  }, 20_000)

  it('retires a verifiably idle capability-incompatible legacy Manager during startup', async () => {
    const { session, input } = await fixture()
    const legacy = await spawnLegacyManager(input)
    const wrapped = stripHealthCapability(legacy.baseUrl, 'item-page-v1')
    const connection = await session.ensure({ ...input, fetch: wrapped })
    expect(connection.discovery.appOwner?.ownerSessionId).toBe(session.ownerSessionId)
    expect(runtimeProcessIsAlive(legacy.pid, legacy)).toBe(false)
  }, 20_000)

  it('refuses takeover of a busy incompatible legacy Manager and keeps it alive', async () => {
    const { session, input } = await fixture()
    const legacy = await spawnLegacyManager(input)
    const registration = { flavor: 'production', instanceId: 'legacy-runtime', pid: process.pid,
      startedAt: new Date().toISOString(), host: '127.0.0.1', port: 18999,
      baseUrl: 'http://127.0.0.1:18999', runtimeToken: 'test-token' }
    const response = await fetch(`${legacy.baseUrl}/v1/runtimes/production/register`, {
      method: 'PUT', headers: { authorization: `Bearer ${legacy.managerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(registration)
    })
    expect(response.ok).toBe(true)
    const wrapped = stripHealthCapability(legacy.baseUrl, 'item-page-v1')
    await expect(session.ensure({ ...input, fetch: wrapped }))
      .rejects.toThrow(/alive but unavailable|kun manager retire/)
    expect(runtimeProcessIsAlive(legacy.pid, legacy)).toBe(true)
  }, 20_000)

  it('fails closed when an incompatible legacy Manager identity cannot be authenticated', async () => {
    const { session, input } = await fixture()
    const legacy = await spawnLegacyManager(input)
    await writeFile(managerDiscoveryPath(input.controlDir), JSON.stringify({ ...legacy, protocolVersion: 4 }))
    await expect(session.ensure(input)).rejects.toThrow(/kun manager retire/)
    expect(runtimeProcessIsAlive(legacy.pid, legacy)).toBe(true)
  }, 20_000)

  it('retires an incompatible Manager whose only Runtime slot pid is already dead', async () => {
    const { session, input } = await fixture()
    const legacy = await spawnLegacyManager(input)
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    const deadPid = child.pid
    expect(deadPid).toBeDefined()
    await new Promise<void>((resolve, reject) => {
      child.once('exit', () => resolve())
      child.once('error', reject)
    })
    const registration = { flavor: 'production', instanceId: 'dead-runtime', pid: deadPid,
      startedAt: '2000-01-01T00:00:00.000Z', host: '127.0.0.1', port: 18999,
      baseUrl: 'http://127.0.0.1:18999', runtimeToken: 'test-token' }
    const response = await fetch(`${legacy.baseUrl}/v1/runtimes/production/register`, {
      method: 'PUT', headers: { authorization: `Bearer ${legacy.managerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(registration)
    })
    expect(response.ok).toBe(true)
    const wrapped = stripHealthCapability(legacy.baseUrl, 'item-page-v1')
    const connection = await session.ensure({ ...input, fetch: wrapped })
    expect(connection.discovery.appOwner?.ownerSessionId).toBe(session.ownerSessionId)
    expect(runtimeProcessIsAlive(legacy.pid, legacy)).toBe(false)
  }, 20_000)

  it('retires an incompatible Manager whose recorded application owner is already dead', async () => {
    const { session, input } = await fixture()
    const legacy = await spawnLegacyManager(input)
    const owner = sessionOwner(988_888_777, 'darwin-v1:never-started')
    await writeFile(managerDiscoveryPath(input.controlDir), JSON.stringify({ ...legacy, appOwner: owner }))
    const wrapped = stripHealthCapability(legacy.baseUrl, 'item-page-v1', { appOwner: owner })
    const connection = await session.ensure({ ...input, fetch: wrapped })
    expect(connection.discovery.appOwner?.ownerSessionId).toBe(session.ownerSessionId)
    expect(runtimeProcessIsAlive(legacy.pid, legacy)).toBe(false)
  }, 20_000)

  it('refuses takeover when an incompatible Manager still has a live application owner', async () => {
    const { session, input } = await fixture()
    const legacy = await spawnLegacyManager(input)
    const identity = runtimeProcessIdentity()
    expect(identity).toBeDefined()
    const owner = sessionOwner(process.pid, identity!, new Date().toISOString())
    await writeFile(managerDiscoveryPath(input.controlDir), JSON.stringify({ ...legacy, appOwner: owner }))
    const wrapped = stripHealthCapability(legacy.baseUrl, 'item-page-v1', { appOwner: owner })
    await expect(session.ensure({ ...input, fetch: wrapped }))
      .rejects.toThrow(/alive but unavailable|kun manager retire|application session/)
    expect(runtimeProcessIsAlive(legacy.pid, legacy)).toBe(true)
  }, 20_000)

  it('retires a legacy Manager whose discovery predates serviceVersion', async () => {
    const { session, input } = await fixture()
    const legacy = await spawnLegacyManager(input)
    const record = { ...legacy } as Record<string, unknown>
    delete record.serviceVersion
    await writeFile(managerDiscoveryPath(input.controlDir), JSON.stringify(record))
    const connection = await session.ensure(input)
    expect(connection.discovery.appOwner?.ownerSessionId).toBe(session.ownerSessionId)
    expect(runtimeProcessIsAlive(legacy.pid, legacy)).toBe(false)
  }, 20_000)
})
