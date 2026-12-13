'use strict'
const assert = require('node:assert/strict')
const { mkdir, readFile, writeFile, access } = require('node:fs/promises')
const { join, delimiter } = require('node:path')

const postUrl = 'https://x.com/i/web/status/123456789012345'

async function prepareXGrokFixture(root, environment) {
  assert.notEqual(process.platform, 'win32', 'The X smoke fixture uses a POSIX executable')
  const bin = join(root, 'x-grok-fixture')
  await mkdir(bin)
  environment.PATH = bin + delimiter + (environment.PATH ?? '')
  environment.XAI_API_KEY = 'must-stay-outside-the-grok-child'
  await writeFile(join(bin, 'grok'), `#!/usr/bin/env node
const assert = require('node:assert/strict')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const args = process.argv.slice(2)
const bin = __dirname
const auth = process.env.GROK_AUTH_PATH
const profile = process.env.GROK_HOME
assert(!process.env.XAI_API_KEY && !process.env.KUN_MANAGER_TOKEN)
assert.equal(process.env.GROK_DISABLE_AUTOUPDATER, '1')
assert.equal(path.dirname(auth), profile)
assert.equal(path.dirname(process.cwd()), fs.realpathSync(profile))
assert.equal(fs.statSync(profile).mode & 0o777, 0o700)
if (args.includes('--version')) {
  console.log('grok 1.0.106')
  process.exit(0)
}
const socket = args[args.indexOf('--leader-socket') + 1]
assert.equal(path.dirname(socket), profile)
assert(args.includes('--no-auto-update'))
if (args.includes('login')) {
  assert(args.includes('--device-auth'))
  assert(!fs.existsSync(auth))
  const leader = net.createServer()
  leader.listen(socket, () => {
    assert(fs.statSync(socket).isSocket())
    fs.writeFileSync(path.join(bin, 'login-process.json'), JSON.stringify({ pid: process.pid, profile }))
    console.log('Open https://accounts.x.ai/device?user_code=KUN1-GROK')
    const timer = setInterval(() => {
      if (!fs.existsSync(path.join(bin, 'signed-in'))) return
      fs.writeFileSync(auth, JSON.stringify({ refresh_token: 'x-grok-fixture-secret', lookups: 0 }), { mode: 0o600 })
      clearInterval(timer)
      leader.close()
    }, 100)
  })
} else {
  assert(args.includes('--no-memory') && args.includes('--no-subagents'))
  assert(args[args.indexOf('--disallowed-tools') + 1].includes('run_terminal_cmd'))
  assert.equal(process.env.GROK_BACKEND_SEARCH, '1')
  const state = JSON.parse(fs.readFileSync(auth, 'utf8'))
  assert.equal(state.refresh_token, 'x-grok-fixture-secret')
  const prompt = args[args.indexOf('-p') + 1]
  const isUser = prompt.includes('exact public X profile')
  const expectedLookups = isUser ? 2 : prompt.includes('its thread or replies') ? 1 : 0
  assert.equal(state.lookups, expectedLookups, 'Persist the last rotated credential before the next query')
  fs.writeFileSync(auth, JSON.stringify({ ...state, lookups: state.lookups + 1 }))
  console.log(JSON.stringify({ structured_output: {
    summary: 'Isolated X lookup succeeded.',
    posts: [{ url: ${JSON.stringify(postUrl)}, author: 'xai', text: 'Verified X fixture', publishedAt: null }],
    profile: isUser ? { url: 'https://x.com/xai', handle: 'xai', name: 'xAI', bio: 'Fixture' } : null,
    citations: [${JSON.stringify(postUrl)}]
  } }))
}
`, { mode: 0o700 })
  return bin
}

function xGrokModelReply(prompt, tools, succeeded, toolOutputs) {
  if (!prompt?.includes('GROK_X_SMOKE_') || succeeded('send_im_message', 'final')) return undefined
  // The first private chat step can only publish an acknowledgement.
  if (!succeeded('send_im_message', 'start')) {
    return { name: 'send_im_message', args: { text: 'Checking X availability.', phase: 'start' } }
  }
  const calls = [
    { name: 'x_search_posts', args: { query: 'announcement' } },
    { name: 'x_get_thread', args: { url_or_id: postUrl } },
    { name: 'x_get_user', args: { handle: 'xai' } }
  ]
  const exposed = new Set(tools.map((tool) => tool.function?.name))
  assert(exposed.has('list_room_apps'), 'Expected the private chat tool catalog after the acknowledgement')
  if (prompt.includes('GROK_X_SMOKE_HIDDEN')) {
    assert(calls.every((call) => !exposed.has(call.name)), 'Disconnected X tools must be hidden from the model')
    return { name: 'send_im_message', args: { text: 'X tools are hidden.', phase: 'final' } }
  }
  assert(calls.every((call) => exposed.has(call.name)), 'Connected X tools must be visible in Xiao Kun')
  const outputs = toolOutputs.map((message) => String(message.content))
  assert(outputs.every((value) => !value.includes('x-grok-fixture-secret')), 'Model received a Grok credential')
  const completed = calls.filter((call) => succeeded(call.name)).length
  const failures = outputs.flatMap((value) => value.match(/"(?:code|status)"\s*:\s*"[^"\r\n]{1,50}"/g) ?? [])
  assert.equal(outputs.filter((value) => value.includes('Isolated X lookup succeeded.') && value.includes(postUrl)).length,
    completed, `Expected X tool results with sources. Result diagnostics: ${failures.join(', ') || 'none'}`)
  const next = calls.find((call) => !succeeded(call.name))
  if (next) return next
  return { name: 'send_im_message', args: { text: `All three X tools returned cited results.\n\n[View X post](${postUrl})`, phase: 'final' } }
}

async function exerciseXGrok({ page, request, openPrivate, poll, fixture, xGrokFixture, profile }) {
  await openPrivate()
  const { roomId } = await request(page, '/v1/agents/chat-entry')
  assert(roomId)
  const connectionPath = '/v1/apps/connections/x'
  const credential = join(profile, 'mcp-oauth', 'native-x-grok.json')
  const editor = page.locator('.rooms-composer .rooms-rich-input')
  const send = async (text, answer) => {
    await editor.fill(text)
    await editor.press('Enter')
    const reply = page.getByText(answer, { exact: true }).first()
    await poll(() => reply.isVisible(), 75000, 'X model reply', { checkTerminalFailure: () => {
      assert(!fixture.snapshot().xGrokFixtureError, fixture.snapshot().xGrokFixtureError)
    } })
    await poll(async () => !(await request(page, `/v1/rooms/${roomId}/direct`)).active, 15000, 'X test turn settles')
  }
  const openApps = async () => {
    await page.locator('.direct-header').getByRole('button', { name: 'More actions' }).click()
    await page.locator('[data-conversation-action="apps"]').click()
  }
  const panel = page.getByRole('dialog', { name: 'Connected apps' })
  const card = panel.getByRole('article', { name: 'X (Grok CLI)' })
  const startLogin = async () => {
    await card.getByRole('button', { name: 'Connect', exact: true }).click()
    await card.getByText('KUN1-GROK', { exact: true }).waitFor()
    assert.equal(await card.getByRole('link', { name: 'Open Grok authorization' }).getAttribute('href'), 'https://accounts.x.ai/device')
  }
  await openApps()
  await startLogin()
  const login = JSON.parse(await readFile(join(xGrokFixture, 'login-process.json'), 'utf8'))
  const { pid } = login
  assert(pid > 1)
  await card.getByRole('button', { name: 'Cancel authorization' }).click()
  await card.getByRole('button', { name: 'Connect', exact: true }).waitFor()
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  await assert.rejects(access(login.profile), { code: 'ENOENT' })
  await assert.rejects(access(credential), { code: 'ENOENT' })

  await startLogin()
  await panel.getByRole('button', { name: 'Close', exact: true }).click()
  await openApps()
  await card.getByText('KUN1-GROK', { exact: true }).waitFor()
  await writeFile(join(xGrokFixture, 'signed-in'), '')
  await card.getByRole('button', { name: 'Disconnect' }).waitFor()
  const stored = await readFile(credential, 'utf8')
  assert(JSON.parse(stored).__enc && !stored.includes('x-grok-fixture-secret'))
  await panel.getByRole('button', { name: 'Close', exact: true }).click()
  await send('GROK_X_SMOKE_QUERY', 'All three X tools returned cited results.')
  assert.equal(await page.getByRole('link', { name: 'View X post', exact: true }).getAttribute('href'), postUrl)
  assert.notEqual(await readFile(credential, 'utf8'), stored, 'Refreshed credential was kept')

  await openApps()
  await card.getByRole('button', { name: 'Disconnect' }).click()
  await card.getByRole('button', { name: 'Connect', exact: true }).waitFor()
  assert.equal((await request(page, connectionPath)).connection.toolCount, 0)
  await assert.rejects(access(credential), { code: 'ENOENT' })
  await panel.getByRole('button', { name: 'Close', exact: true }).click()
  await send('GROK_X_SMOKE_HIDDEN', 'X tools are hidden.')
  return { deviceAuthorization: true, pendingRestored: true, cancelledOwnedProcess: true, tools: 3, disconnectRevokedTools: true }
}

module.exports = { prepareXGrokFixture, exerciseXGrok, xGrokModelReply }
