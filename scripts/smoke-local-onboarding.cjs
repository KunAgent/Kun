'use strict'
// node scripts/smoke-development-direct-chat.cjs --local-onboarding-only --locale zh
// No saved provider, launch overrides, or enabled profiles. Only the executables
// and their protocol replies are fixtures; discovery and consent use the desktop.
const assert = require('node:assert/strict')
const { mkdir, writeFile } = require('node:fs/promises')
const { delimiter, join } = require('node:path')

async function installLocalAgents(settings, env, home) {
  assert.notEqual(process.platform, 'win32', 'The offline CLI fixtures use POSIX launchers')
  const { port, dataDir } = settings.agents.kun
  settings.agents.kun = { port, dataDir }
  delete settings.provider
  for (const key of Object.keys(env)) {
    if (/^(?:ANTHROPIC|OPENAI|CLAUDE|CODEX|GOOGLE|GEMINI|AGY|ANTIGRAVITY)_|_(?:API_KEY|TOKEN)$/.test(key)) delete env[key]
  }
  const bin = join(home, '.local', 'bin')
  await mkdir(bin, { recursive: true })
  env.PATH = [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter)
  const cli = async (name, body) => writeFile(join(bin, name), `#!${process.execPath}\n${body}\n`, { mode: 0o755 })
  await cli('claude', `console.log(process.argv.includes('--version') ? '2.1.150 (Claude Code)' : '{"loggedIn":false}')`)
  await cli('agy', `if (process.argv.includes('--version')) console.log('agy 1.4.0')`)
  await cli('codex', `
if (process.argv.includes('--version')) { console.log('codex-cli 0.200.0'); process.exit(0) }
if (!process.argv.includes('app-server')) process.exit(1)
const results = {
  initialize: { userAgent: 'codex/0.200.0', codexHome: ${JSON.stringify(join(home, '.codex'))} },
  'account/read': { requiresOpenaiAuth: true, account: { type: 'chatgpt', email: 'test@example.invalid', planType: 'plus' } },
  'model/list': { data: [{ id: 'codex-offline', model: 'codex-offline', displayName: 'Codex Offline',
    description: 'Local fixture', hidden: false, isDefault: true, defaultReasoningEffort: 'medium' }], nextCursor: null }
}
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { method, id } = JSON.parse(line)
  if (id == null) return
  const reply = results[method] ? { result: results[method] } : { error: { code: -32601, message: 'unsupported' } }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, ...reply }))
})`)
}

async function exerciseLocalOnboarding({ page, capture, request, recordDiagnostic }) {
  const state = () => page.evaluate(async () => {
    const settings = await window.kunGui.getSettings()
    const routes = settings.agents.kun.harnesses
    return { complete: settings.initialSetupCompleted, selected: routes.defaultHarnessId,
      enabled: routes.enabledProfiles.map(({ harnessId, credentialMode }) => [harnessId, credentialMode]) }
  })
  const choice = page.locator('[data-onboarding-local-choice="codex"]')
  await choice.waitFor({ timeout: 45_000 })
  const catalog = await request(page, '/v1/harnesses?wait_ms=3000&include_disabled=true')
  const diagnostics = catalog.harnesses.filter(({ definition: def }) => ['claude-code', 'codex', 'antigravity'].includes(def.id))
    .map(({ definition: def, status }) => ({ id: def.id, modes: def.credentialModes, transport: def.transport,
      builtin: def.builtin, installed: status.installed, login: status.login, reason: status.reasonCode,
      bundled: status.resolvedCommand?.includes('node_modules'), stub: status.resolvedCommand?.includes('kun-rooms-desktop-smoke-') }))
  await recordDiagnostic('detected', diagnostics)
  assert.equal(diagnostics.find(({ id }) => id === 'codex')?.stub, true, 'Only connect the disposable Codex stub')
  await page.locator('[data-onboarding-local-status="outdated"]').filter({ hasText: 'Antigravity' }).waitFor()
  if (diagnostics.some(row => row.id === 'claude-code' && row.login === 'signed-out')) {
    const login = page.locator('[data-onboarding-local-status="login"]').filter({ hasText: 'Claude Code' })
    await login.locator('[data-onboarding-copy-login]').waitFor()
    assert.match(await login.innerText(), /\/login/)
    assert.doesNotMatch(await login.innerText(), /node_modules|kun-rooms-desktop-smoke-/)
  }
  assert.equal(await page.locator('.kun-onb-steps li').count(), 2)
  assert.equal(await page.locator('[data-onboarding-primary]').isEnabled(), true)
  await capture('local-welcome')
  await choice.click()
  await page.locator('[data-onboarding-step="permission"]').waitFor()
  assert.deepEqual(await state(), { complete: false, selected: 'kun', enabled: [] })
  await capture('local-permission')
  const skip = process.argv.includes('--skip-local-onboarding')
  await page.locator(skip ? '[data-onboarding-skip]' : '[data-onboarding-primary]').click()
  await page.locator('[data-onboarding-step]').waitFor({ state: 'detached', timeout: 45_000 })
  if (!skip) {
    await page.locator('.guided-tour-pop').first().waitFor()
    await page.keyboard.press('Escape')
  } else {
    assert.deepEqual(await state(), { complete: true, selected: 'kun', enabled: [] })
    const resume = page.locator('[data-composer-connect]:visible').first()
    await resume.waitFor({ timeout: 30_000 })
    assert.match(await resume.innerText(), /Connect Agent or model|连接 Agent 或模型/)
    assert.equal(await page.locator('.guided-tour-pop').count(), 0, 'Skip must not open a second modal')
    await capture('local-resume')
    await resume.click()
    const connect = page.locator('[data-composer-local-agent="codex"]')
    await connect.waitFor()
    await capture('local-skipped')
    await connect.click()
    await page.locator('[data-agent-catalog-preview="codex"]').waitFor()
    await page.locator('[data-composer-model-panel]').getByText(/codex-offline|Codex Offline/i).first().click()
  }
  await page.locator('[data-composer-model-trigger]:visible').filter({ hasText: /codex-offline|Codex Offline/i }).first().waitFor()
  await capture('local-chat')
  const result = await state()
  assert.deepEqual(result, { complete: true, selected: skip ? 'kun' : 'codex', enabled: [['codex', 'native-login']] })
  return result
}
module.exports = { installLocalAgents, exerciseLocalOnboarding }
