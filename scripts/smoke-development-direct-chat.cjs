#!/usr/bin/env node
'use strict'

// Exercise the real Electron renderer/preload/main/Manager/Runtime composition.
// All model responses are deterministic and offline. Application settings, data,
// discovery/control files, Git repositories and processes belong to this run.
const { exercisePersonalAgentIm, exercisePersonalAgentImStorage } = require('./smoke-personal-agent-im.cjs')
const { exercisePersonalAgentWorkspace } = require('./smoke-personal-agent-workspace.cjs')
const { startDirectModel } = require('./smoke-direct-model.cjs')
const { exerciseDirectChat } = require('./smoke-direct-controls.cjs')
const { exerciseAgentModelControls } = require('./smoke-agent-model-controls.cjs')
const { exercisePinStream } = require('./smoke-rooms-pin-stream.cjs')
const { exerciseRoomApprovals } = require('./smoke-room-approvals.cjs')
const { exerciseAgentChatWorkbench, openAgentPrivateChat, openCodeConversation } = require('./smoke-agent-chat-workbench.cjs')
const { exerciseAgentChatManagement } = require('./smoke-agent-chat-manage.cjs')
const { exerciseLayeredAvatarControls } = require('./smoke-layered-avatar-controls.cjs')
const { exerciseDesktopWithoutWardrobe } = require('./smoke-wardrobe-drops.cjs')
const { exerciseWorkAnnotations } = require('./smoke-work-annotations.cjs')
const { exerciseWorkSelectionMenu } = require('./smoke-work-selection-menu.cjs')
const { exerciseWorkLayout } = require('./smoke-work-layout.cjs')
const { exerciseWorkTabMenu } = require('./smoke-work-tab-menu.cjs')
const { exerciseWorkAssistantAgent } = require('./smoke-work-assistant-agent.cjs')
const { exerciseOnboarding } = require('./smoke-onboarding.cjs')
const { installLocalAgents, exerciseLocalOnboarding } = require('./smoke-local-onboarding.cjs')
const { exerciseWhatsNew } = require('./smoke-whats-new.cjs')
const { exerciseGuidedTours } = require('./smoke-guided-tours.cjs')
const { prepareXGrokFixture, exerciseXGrok } = require('./smoke-x-grok.cjs')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { execFile, spawn } = require('node:child_process')
const { existsSync } = require('node:fs')
const { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } = require('node:fs/promises')
const { createServer } = require('node:http')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { promisify } = require('node:util')
const { _electron } = require('playwright-core')
const { makeTreeWritable } = require('./smoke-packaged-extensions.cjs')
const {
  createIsolatedEnvironment, desktopSmokeSettings, desktopSmokeWorkspaceParent,
  desktopUserDataCandidates, platformDesktopArguments, stopIsolatedServiceManager,
  stopIsolatedSharedRuntime, releaseChildProcessHandles, withTimeout
} = require('./smoke-packaged-extension-desktop-runtime.cjs')
const {
  availablePort, argumentValue, positiveIntegerArgument, terminateProcessTree
} = require('./smoke-packaged-extension-desktop-process.cjs')
const { developmentRendererEnvironment } = require('./development-renderer-environment.cjs')
const { findWorkbenchWindow } = require('./smoke-packaged-video-editor-desktop.cjs')
const { poll } = require('./lib/smoke-process-utils.cjs')

const exec = promisify(execFile)
const ROOM_NAME = 'Rooms desktop smoke'
const TASK_TITLE = 'Create desktop evidence file'
const TASK_PROMPT = 'Create desktop-smoke.txt containing isolated desktop runtime and have it reviewed.'
const FILE_CONTENT = 'isolated desktop runtime\n'
const MODEL = 'deepseek-chat'
const VALIDATION_COMMAND = `node -e "console.log('rooms verification proof')"`

async function main() {
  const repositoryRoot = resolve(__dirname, '..')
  assert(!(process.argv.includes('--personal-workspace-only') && process.argv.includes('--real-model')),
    'Personal workspace evidence must stay offline')
  assert(!(process.argv.includes('--agent-models-only') && process.argv.includes('--real-model')),
    'Agent model controls evidence must stay offline')
  assert(!(process.argv.includes('--avatar-only') && process.argv.includes('--real-model')),
    'Layered avatar evidence must stay offline')
  assert(!(process.argv.includes('--wardrobe-only') && process.argv.includes('--real-model')),
    'Desktop wardrobe removal evidence must stay offline')
  const localOnboarding = process.argv.includes('--local-onboarding-only')
  assert(!(localOnboarding && process.argv.includes('--real-model')), 'Local Agent onboarding must stay offline')
  const xGrokOnly = process.argv.includes('--x-grok-only')
  assert(!(xGrokOnly && process.argv.includes('--real-model')), 'X connector evidence must stay offline')
  const timeoutMs = positiveIntegerArgument('--timeout-ms', 180_000)
  const evidenceRoot = resolve(argumentValue('--evidence') ?? join(repositoryRoot, 'dist', 'rooms-direct-smoke'))
  for (const entry of ['out/main/index.js', 'kun/dist/cli/serve-entry.js']) {
    assert(existsSync(join(repositoryRoot, entry)), `Missing ${entry}; run npm run build first`)
  }
  const electronPackage = join(repositoryRoot, 'node_modules', 'electron')
  const electronPathFile = join(electronPackage, 'path.txt')
  assert(existsSync(electronPathFile), 'Electron binary is not installed; install dependencies before this offline smoke')
  const electronExecutable = join(electronPackage, 'dist', (await readFile(electronPathFile, 'utf8')).trim())
  assert(existsSync(electronExecutable), 'Electron executable is missing; install dependencies before this offline smoke')
  const temporaryRoot = await realpath(await mkdtemp(join(tmpdir(), 'kun-rooms-desktop-smoke-')))
  const home = join(temporaryRoot, 'home')
  const profile = join(home, '.kun', 'data')
  const userData = join(temporaryRoot, 'electron-user-data')
  const appData = join(temporaryRoot, 'app-data')
  const localAppData = join(temporaryRoot, 'local-app-data')
  const temporaryDirectory = join(temporaryRoot, 'tmp')
  const workspaceParent = desktopSmokeWorkspaceParent(repositoryRoot)
  await mkdir(workspaceParent, { recursive: true })
  const workspaceRoot = await mkdtemp(join(workspaceParent, 'rooms with spaces-'))
  let rendererProcess, electronApplication, electronProcess, page, modelFixture, result, primaryError
  let rendererOutput = '', electronOutput = ''
  const pageErrors = []
  const screenshots = []
  const recordDiagnostic = async (name, value) => {
    assert(/^[a-z0-9-]+$/.test(name), 'Diagnostic name must stay within the evidence directory')
    await writeFile(join(evidenceRoot, name + '.json'), JSON.stringify(value, null, 2) + '\n')
  }
  const capture = async (name, surface = page) => {
    const path = join(evidenceRoot, `${name}.png`)
    await surface.screenshot({ path })
    screenshots.push(path)
  }
  try {
    await Promise.all([home, profile, userData, appData, localAppData, temporaryDirectory, evidenceRoot]
      .map((directory) => mkdir(directory, { recursive: true })))
    const runtimePort = await availablePort()
    let rendererPort = await availablePort()
    while (rendererPort === runtimePort) rendererPort = await availablePort()
    const isolatedEnvironment = developmentRendererEnvironment(createIsolatedEnvironment(process.env, {
      home, appData, localAppData, temporaryDirectory
    }), { rendererPort, temporaryRoot })
    isolatedEnvironment.NODE_ENV = 'development'
    const xGrokFixture = xGrokOnly ? await prepareXGrokFixture(temporaryRoot, isolatedEnvironment) : undefined
    if (process.argv.includes('--work-annotations-only')) isolatedEnvironment.KUN_STARTUP_TIMEOUT_MS = String(timeoutMs)
    // Development builds fake an upgrade from this version to show the post-update dialog.
    if (process.argv.includes('--whats-new-only')) isolatedEnvironment.KUN_RELEASE_NOTICE_FROM = argumentValue('--whats-new-from') ?? '0.3.8'
    // Exclude ambient Git hooks, signing and global config from the disposable repository.
    const gitConfig = join(temporaryRoot, 'git-config')
    await writeFile(gitConfig, '')
    Object.assign(isolatedEnvironment, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: gitConfig })
    const git = (args) => exec('git', ['-C', workspaceRoot, ...args], { env: isolatedEnvironment })
    await git(['init', '-b', 'develop'])
    await git(['config', 'user.name', 'Rooms Desktop Smoke'])
    await git(['config', 'user.email', 'rooms-desktop@example.test'])
    await writeFile(join(workspaceRoot, 'baseline.txt'), 'baseline\n')
    await git(['add', 'baseline.txt'])
    await git(['commit', '-m', 'test: seed isolated rooms repository'])
    const baselineSha = (await git(['rev-parse', 'HEAD'])).stdout.trim()

    modelFixture = await startDirectModel({ real: process.argv.includes('--real-model') })
    const theme = argumentValue('--theme') === 'dark' ? 'dark' : 'light'
    const locale = argumentValue('--locale') === 'zh' ? 'zh' : 'en'
    const onboarding = localOnboarding || process.argv.includes('--onboarding-only')
    const settings = { ...desktopSmokeSettings(runtimePort, workspaceRoot, profile), locale, theme, initialSetupCompleted: !onboarding }
    settings.agents.kun.baseUrl = modelFixture.baseUrl
    settings.agents.kun.apiKey = 'rooms-desktop-offline-fixture'
    settings.agents.kun.model = modelFixture.snapshot().model
    // The loopback fixture stands in for the official DeepSeek API, but a
    // deepseek-* model on any other host is an unproven relay and falls back to
    // a 32k window. That is below a private chat's own prompt and tool overhead,
    // so every step force-compacts the turn away and the scripted model never
    // sees its own start message. Declare the official window on the built-in
    // connection, as a user does for a relay in the model editor.
    const declared = { source: 'user', status: 'declared', observedAt: new Date().toISOString() }
    const fixtureModels = ['deepseek-v4-flash', 'deepseek-v4-pro']
    settings.provider = { apiKey: settings.agents.kun.apiKey, baseUrl: modelFixture.baseUrl,
      providers: [{ id: 'deepseek', models: fixtureModels, modelProfiles: Object.fromEntries(fixtureModels.map((id) => [id,
        { metadata: { schemaVersion: 1, overrides: { contextWindowTokens: 1_000_000 },
          overrideEvidence: { contextWindowTokens: declared }, observations: [] } }])) }] }
    if (process.argv.includes('--personal-workspace-only')) {
      // Existing exact-origin local-development policy; public SSRF rules stay unchanged.
      settings.agents.kun.browserUse = { ...settings.agents.kun.browserUse, enabled: true, mode: 'local-development' }
    }
    const allocatedPorts = new Set([runtimePort, rendererPort, new URL(modelFixture.baseUrl).port].map(Number))
    const nextPort = async () => {
      let port
      do { port = await availablePort() } while (allocatedPorts.has(port))
      allocatedPorts.add(port)
      return port
    }
    settings.claw = { im: { enabled: false, port: await nextPort() } }
    settings.schedule = { internal: { port: await nextPort() } }
    if (localOnboarding) await installLocalAgents(settings, isolatedEnvironment, home)
    const serializedSettings = `${JSON.stringify(settings, null, 2)}\n`
    await Promise.all(desktopUserDataCandidates({ platform: process.platform, home, appData, explicitUserData: userData })
      .map(async (directory) => {
        await mkdir(directory, { recursive: true })
        await writeFile(join(directory, 'kun-settings.json'), serializedSettings)
      }))
    rendererProcess = spawn(process.execPath, [join(repositoryRoot, 'node_modules/vite/bin/vite.js'),
      '--config', join(repositoryRoot, 'scripts/vite-development-renderer.config.mjs'), '--logLevel', 'warn'], {
      cwd: repositoryRoot, env: isolatedEnvironment, detached: process.platform !== 'win32',
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    })
    for (const stream of [rendererProcess.stdout, rendererProcess.stderr]) {
      stream.on('data', (chunk) => { rendererOutput = `${rendererOutput}${chunk}`.slice(-64 * 1024) })
    }
    await poll(async () => {
      assert.equal(rendererProcess.exitCode, null, 'Development renderer exited')
      try { return (await fetch(`http://127.0.0.1:${rendererPort}`, { signal: AbortSignal.timeout(1000) })).ok }
      catch { return false }
    }, timeoutMs, 'renderer server startup')
    electronApplication = await _electron.launch({
      executablePath: electronExecutable, args: [`--user-data-dir=${userData}`, '--no-first-run',
        '--disable-background-networking', '--disable-component-update', '--disable-default-apps',
        ...platformDesktopArguments(process.platform), repositoryRoot],
      cwd: repositoryRoot, env: isolatedEnvironment, chromiumSandbox: true, timeout: timeoutMs
    })
    electronProcess = electronApplication.process()
    for (const stream of [electronProcess.stdout, electronProcess.stderr]) {
      stream?.on('data', (chunk) => { electronOutput = `${electronOutput}${chunk}`.slice(-64 * 1024) })
    }
    page = await findWorkbenchWindow(electronApplication, timeoutMs)
    page.setDefaultTimeout(30_000)
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (message) => { if (message.type() === 'error' && message.text().includes('same key')) pageErrors.push(message.text()) })
    // A cold isolated Vite cache can take longer than the per-action timeout on a busy host.
    await page.waitForLoadState('domcontentloaded', { timeout: timeoutMs })
    await resize(electronApplication, 1360, 900)
    await page.locator(onboarding ? '[data-onboarding-step]' : '[data-workspace-mode-trigger]').first().waitFor({ timeout: timeoutMs })
    const exercise = localOnboarding ? exerciseLocalOnboarding : onboarding ? exerciseOnboarding
      : xGrokOnly ? exerciseXGrok
      : process.argv.includes('--whats-new-only') ? exerciseWhatsNew
      : process.argv.includes('--guided-tours-only') || process.argv.includes('--code-tour-only') ? exerciseGuidedTours
      : process.argv.includes('--agent-models-only') ? exerciseAgentModelControls
      : process.argv.includes('--personal-workspace-only') ? exercisePersonalAgentWorkspace
      : process.argv.includes('--personal-im-storage-only') ? exercisePersonalAgentImStorage
      : process.argv.includes('--personal-im-only') ? exercisePersonalAgentIm
      : process.argv.includes('--avatar-only') ? exerciseLayeredAvatarControls
      : process.argv.includes('--wardrobe-only') ? exerciseDesktopWithoutWardrobe
      : process.argv.includes('--workbench-only') ? exerciseAgentChatWorkbench
      : process.argv.includes('--manage-only') ? exerciseAgentChatManagement
      : process.argv.includes('--work-annotations-only') ? exerciseWorkAnnotations
      : process.argv.includes('--work-selection-only') ? exerciseWorkSelectionMenu
      : process.argv.includes('--work-only') ? exerciseWorkLayout
      : process.argv.includes('--work-tab-menu-only') ? exerciseWorkTabMenu
      : process.argv.includes('--work-assistant-only') ? exerciseWorkAssistantAgent
      : process.argv.includes('--approvals') ? exerciseRoomApprovals
        : process.argv.includes('--pin-stream') ? exercisePinStream : exerciseDirectChat
    const exercised = exercise({ page, request: runtimeRequest, poll, capture, recordDiagnostic, fixture: modelFixture,
      application: electronApplication, workspaceRoot, xGrokFixture, profile, real: process.argv.includes('--real-model'),
      resize: (width, height) => resize(electronApplication, width, height),
      switchCode: () => switchMode(page, 'chat'),
      openPrivate: (name) => openAgentPrivateChat({ page, name, switchCode: () => switchMode(page, 'chat') }),
      openConversation: (roomId, privateName) => openCodeConversation({ page, poll, roomId, privateName,
        switchCode: () => switchMode(page, 'chat') }),
      approve: (ref) => installNativeConsentFixture(electronApplication, ref) })
    const direct = await (process.argv.includes('--agent-models-only')
      ? withTimeout(exercised, 180_000, 'exercising the offline Agent model controls')
      : process.argv.includes('--personal-workspace-only')
      ? withTimeout(exercised, 300_000, 'exercising the offline personal workspace')
      : process.argv.includes('--personal-im-storage-only')
      ? withTimeout(exercised, 15_000, 'probing actual OS credential storage; verification blocked')
      : process.argv.includes('--personal-im-only') ? withTimeout(exercised, 180_000, 'exercising native IM cards') : exercised)
    assert.deepEqual(pageErrors, [], 'Renderer uncaught exceptions')
    result = { ok: true, direct, model: modelFixture.snapshot(), pageErrors, screenshots }
    await writeFile(join(evidenceRoot, 'report.json'), JSON.stringify(result, null, 2) + '\n')
  } catch (error) {
    await capture('failure').catch(() => undefined)
    await captureIsolatedLogs(temporaryRoot, evidenceRoot).catch(() => undefined)
    if (page) await writeFile(join(evidenceRoot, 'failure-page.txt'), await page.locator('body').innerText().catch(() => '')).catch(() => undefined)
    primaryError = new Error(`${error.stack ?? error}\nFixture: ${JSON.stringify(modelFixture?.snapshot())}\nRenderer:\n${rendererOutput}\nElectron:\n${electronOutput}`)
    await writeFile(join(evidenceRoot, 'failure.txt'), primaryError.stack).catch(() => undefined)
  } finally {
    modelFixture?.release()
    const errors = []
    const cleanup = async (operation) => {
      try { await withTimeout(operation, 20_000, 'cleaning isolated Rooms smoke') }
      catch (error) { errors.push(error.message) }
    }
    let closing
    if (electronApplication) {
      await withTimeout(electronApplication.evaluate(({ dialog }) => {
        const fixture = globalThis.__roomsSmokeNativeConsent
        if (fixture) dialog.showMessageBox = fixture.original
      }), 3000, 'restoring native consent fixture').catch(() => undefined)
      closing = electronApplication.close()
      await withTimeout(closing, 3000, 'closing isolated Electron').catch(() => undefined)
    }
    if (electronProcess) await cleanup(terminateProcessTree(electronProcess, process.platform,
      { timeoutMs: 15_000, detached: process.platform !== 'win32' }))
    await cleanup(stopIsolatedSharedRuntime(repositoryRoot, profile))
    await cleanup(stopIsolatedServiceManager(home, profile))
    if (closing) await withTimeout(closing, 1000, 'settling Electron').catch(() => undefined)
    releaseChildProcessHandles(electronProcess)
    if (rendererProcess) await cleanup(terminateProcessTree(rendererProcess, process.platform,
      { timeoutMs: 15_000, detached: process.platform !== 'win32' }))
    releaseChildProcessHandles(rendererProcess)
    if (modelFixture) await cleanup(modelFixture.close())
    await cleanup(Promise.all([makeTreeWritable(temporaryRoot), makeTreeWritable(workspaceRoot)]))
    await cleanup(Promise.all([temporaryRoot, workspaceRoot]
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }))))
    if (errors.length) primaryError = new Error(`${primaryError?.stack ?? ''}\nCleanup failures: ${errors.join('; ')}`)
  }
  if (primaryError) throw primaryError
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

async function installNativeConsentFixture(application, approvalRef) {
  await application.evaluate(({ dialog }, expectedRef) => {
    const original = dialog.showMessageBox
    const state = { original, calls: 0 }
    globalThis.__roomsSmokeNativeConsent = state
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1) ?? {}
      if (state.calls === 0 && options.title === 'Approve tool action' &&
        options.message === 'Allow this pending Kun tool action once?' &&
        options.detail?.startsWith(`Approval reference: ${expectedRef}\n\n`) &&
        JSON.stringify(options.buttons) === JSON.stringify(['Allow once', 'Cancel'])) {
        state.calls += 1
        dialog.showMessageBox = original
        return { response: 0, checkboxChecked: false }
      }
      return original.apply(dialog, args)
    }
  }, approvalRef)
}


async function captureIsolatedLogs(root, destination) {
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && (entry.name === 'manager.log' || /^kun-.*\.log$/u.test(entry.name))) {
      const path = join(entry.parentPath ?? entry.path, entry.name)
      const name = path.slice(root.length + 1).replace(/[^A-Za-z0-9_.-]/g, '_')
      await writeFile(join(destination, name), await readFile(path))
    }
  }
}


function runtimeRequest(page, path, method = 'GET', body) {
  return page.evaluate(async ({ path, method, body }) => {
    const response = await globalThis.kunGui.runtimeRequest(path, method,
      body === undefined ? undefined : JSON.stringify(body))
    if (!response.ok) throw new Error(`${method} ${path} (${response.status}): ${response.body}`)
    return JSON.parse(response.body)
  }, { path, method, body })
}

async function switchMode(page, mode) {
  await page.locator(`[role="tab"][data-workspace-mode="${mode}"]`).click()
  await page.locator(`[data-workspace-mode-trigger][data-workspace-mode="${mode}"]`).first().waitFor()
}


function resize(application, width, height) {
  return application.evaluate(({ BrowserWindow }, bounds) => {
    const window = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed())
    window?.setMinimumSize(480, 480)
    window?.setBounds({ x: 20, y: 20, ...bounds })
  }, { width, height })
}

main().catch((error) => { process.stderr.write(String(error.stack ?? error) + "\n"); process.exitCode = 1 })
