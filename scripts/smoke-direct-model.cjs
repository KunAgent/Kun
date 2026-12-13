'use strict'
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { readFile } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { homedir } = require('node:os')
const { xGrokModelReply } = require('./smoke-x-grok.cjs')

// A loopback model-only fixture. It never creates Rooms/Agents/requests.
// Real mode forwards isolated prompts using the existing configured DeepSeek account.
async function startDirectModel({ real = false } = {}) {
  let credential, upstream, realModel
  if (real) {
    const dataDir = join(homedir(), '.kun/data')
    const registry = JSON.parse(await readFile(join(dataDir, 'model-connections.v1.json'), 'utf8'))
    const provider = registry.profiles.deepseek
    assert(provider?.kind === 'http' && provider.endpointFormat === 'chat_completions' && provider.credentialRef)
    const root = resolve(__dirname, '../kun/dist')
    const { createSecretEncryptor, defaultSecretCommandRunner } = await import(pathToFileURL(join(root, 'security/secret-store.js')))
    const { ExtensionCredentialStore } = await import(pathToFileURL(join(root, 'services/extension-credential-store.js')))
    const keyProvider = await createSecretEncryptor({ keyFilePath: join(dataDir, 'secret.key'), run: defaultSecretCommandRunner, canBootstrapKeyFileFallback: () => false })
    const store = new ExtensionCredentialStore({ dataDir, profileId: 'default', keyProvider })
    credential = (await store.get(provider.credentialRef))?.apiKey
    assert(credential, 'Configured model credential is unavailable')
    upstream = provider.baseUrl.replace(/\/$/, '') + '/chat/completions'
    realModel = registry.defaultProviderId === 'deepseek' ? registry.defaultModel : provider.selectedModel
    assert(provider.models.includes(realModel))
  }
  const stats = { real, model: realModel ?? 'deepseek-chat', calls: 0, mainCalls: 0, backgroundCalls: 0, byPrompt: {}, models: {}, blocked: 0, automaticReviews: 0, benchmarkChunks: [] }
  let held = false, releaseHold = () => {}, lastPrompt = 'background'
  const heldBrowserPrompts = new Set()
  const hold = async () => { held = true; await new Promise((resolve) => { releaseHold = resolve }); held = false }
  const server = createServer(async (request, response) => {
    try {
      if (request.method === 'GET') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ data: [{ id: realModel ?? 'deepseek-chat' }, { id: 'deepseek-reasoner' }] })); return }
      const chunks = []; for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      const messages = body.messages ?? []
      // A connection decision is a new host-owned continuation, not another
      // copy of the earlier user request. Keep its tool history scoped to it.
      const intentIndex = messages.findLastIndex((item) => item.role === 'user' &&
        /User message:|The user (?:skipped connecting|connected) app im\./.test(JSON.stringify(item.content)))
      const user = messages[intentIndex]
      const prompt = user ? JSON.stringify(user.content).split('User message:').at(-1).slice(0, 500) : undefined
      if (prompt) lastPrompt = prompt
      const count = (stats.byPrompt[lastPrompt] ?? 0) + 1
      stats.byPrompt[lastPrompt] = count; stats.calls++; stats.models[body.model] = (stats.models[body.model] ?? 0) + 1
      if (prompt) stats.mainCalls++; else stats.backgroundCalls++
      if (real && (count > 10 || stats.calls > 80)) { stats.blocked++; response.writeHead(429); response.end('{"error":{"message":"Acceptance model-call budget reached"}}'); return }
      if (real) {
        const abort = new AbortController()
        response.on('close', () => abort.abort())
        const result = await fetch(upstream, { method: 'POST', signal: abort.signal, headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...body, model: realModel, max_tokens: Math.min(body.max_tokens ?? 2048, 2048), thinking: { type: 'disabled' }, reasoning_effort: undefined }) })
        response.writeHead(result.status, { 'Content-Type': result.headers.get('content-type') ?? 'application/json' })
        for await (const chunk of result.body) response.write(chunk)
        response.end(); return
      }
      if (!real && prompt?.includes('STREAM_BENCH')) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        for (let i = 0; i < 100; i++) {
          stats.benchmarkChunks.push(Date.now())
          response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'word' + i + ' ' }, finish_reason: null }] }) + '\n\n')
          await new Promise((resolve) => setTimeout(resolve, 40))
        }
        response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n')
        response.end('data: [DONE]\n\n'); return
      }
      if (prompt?.includes('HOLD_RESPONSE') && !held) await hold()
      const memory = JSON.stringify(messages).includes('agent_memory_capture')
      const review = JSON.stringify(messages).includes('hostApprovalReason')
      if (review) stats.automaticReviews++
      const last = messages.at(-1)
      const afterIntent = messages.slice(intentIndex + 1)
      const calls = afterIntent.flatMap((item) => item.role === 'assistant' ? item.tool_calls ?? [] : [])
      const resultIds = new Set(afterIntent.filter((item) => item.role === 'tool').map((item) => item.tool_call_id))
      const succeeded = (name, phase) => calls.some((call) => {
        if (call.function?.name !== name || !resultIds.has(call.id)) return false
        if (!phase) return true
        try { return JSON.parse(call.function.arguments).phase === phase } catch { return false }
      })
      const started = succeeded('send_im_message', 'start')
      const wrote = succeeded('write')
      const finished = succeeded('send_im_message', 'final')
      const browserUrl = /WORKSPACE_BROWSER_OPEN (http:\/\/127\.0\.0\.1:\d+\/workspace-browser)/.exec(prompt ?? '')?.[1]
      if (browserUrl && !memory && !review && succeeded('browser_use') && !heldBrowserPrompts.has(prompt)) {
        heldBrowserPrompts.add(prompt)
        await hold()
      }
      let content = review ? JSON.stringify({ decision: 'allow', riskLevel: 'low', rationale: 'Isolated fixture write requested by the user.' }) : memory ? '{"candidates":[]}' : prompt ? '你好！我可以帮你处理问题和文件。' : 'Private chat'
      if (messages.some((item) => item.role === 'system' && String(item.content).includes('You are Kun writing editor.'))) {
        const requestText = messages.map((item) => String(item.content)).join('\n')
        const selected = /<<<EDIT_SCOPE\s*\n([\s\S]*?)\n>>>/.exec(requestText)?.[1] ?? ''
        if (requestText.includes('HOLD_SELECTION')) await hold()
        const replacement = requestText.includes('再短一点') ? '更新后，选中文字即可调用助手，确认修订后写入文件。'
          : selected.replace('这次更新之后，', '更新后，').replace('就能让它帮你', '即可').replace('或者重新整理格式', '或整理格式').replace('修改的结果会先以修订的方式展示出来，等你确认以后才会真正写进文件', '改动以修订形式展示，确认后才写入文件')
        content = '<<<EDIT\n' + replacement + '\n>>>'
      }
      let tool
      if (prompt && !memory && !review) {
        const external = /EXTERNAL_FILE_B64:([A-Za-z0-9_-]+)/.exec(prompt)
        const artifact = prompt.includes('WORKSPACE_ARTIFACT')
        const command = artifact ? { path: 'workspace-evidence.txt', content: 'Saved personal workspace artifact v1\n' } : external ? { path: Buffer.from(external[1], 'base64url').toString(), content: 'external verified\n' } : prompt.includes('PROJECT_FILE') ? { path: 'project-result.txt', content: 'project verified\n' } :
          prompt.includes('UPDATE_FILE') ? { path: 'hello.txt', content: 'updated by Kun\n' } :
          prompt.includes('CREATE_FILE') ? { path: 'hello.txt', content: 'hello from Kun\n' } : undefined
        const xReply = xGrokModelReply(prompt, body.tools ?? [], succeeded, afterIntent.filter((item) => item.role === 'tool'))
        const outgoing = xReply ?? (browserUrl
          ? !started ? { name: 'send_im_message', args: { text: 'Opening the isolated browser evidence page.', phase: 'start' } }
            : !succeeded('browser_use') ? { name: 'browser_use', args: { action: 'open', url: browserUrl } }
              : !finished ? { name: 'send_im_message', args: { text: 'Browser evidence inspected.', phase: 'final' } } : null
          : prompt.includes('IM_CONNECTION_SMOKE_')
          ? !succeeded('request_app_connection') ? { name: 'request_app_connection', args: {
            serverId: prompt.includes('IM_CONNECTION_SMOKE_weixin') ? 'im.weixin' : 'im.feishu',
            reason: 'Continue our conversation from your phone using this same Agent.' } } : null
          : command
          ? !started ? { name: 'send_im_message', args: { text: '我先检查任务并创建文件。', phase: 'start' } }
            : !wrote ? { name: 'write', args: command }
              : !finished ? { name: 'send_im_message', args: { text: '文件已完成，并保存在当前工作目录。', phase: 'final',
                ...(artifact ? { attachments: [{ path: 'workspace-evidence.txt' }] } : {}) } } : null
          : !finished ? { name: 'send_im_message', args: { text: content, phase: 'final' } } : null)
        if (outgoing) tool = { id: 'call_' + stats.calls, type: 'function', function: { name: outgoing.name, arguments: JSON.stringify(outgoing.args) } }
      }
      if (wrote && !review && !memory) content = /denied|not allowed/i.test(JSON.stringify(messages.findLast((item) => item.role === 'tool')?.content)) ? '这一步已被拒绝，未修改文件。' : '文件已完成，并保存在当前工作目录。'
      if (messages.some((item) => item.role === 'user' && JSON.stringify(item.content).includes('解释公式中最后一个 x 从哪里来'))) {
        assert.equal(body.tools?.length ?? 0, 0, 'Page comments run without mutation tools')
        tool = undefined
        content = JSON.stringify({
          text: '可以在这段后面补一句，让读者把文字和公式对应起来。',
          suggestion: { kind: 'insertAfter', text: '公式中最后一个 x 就是这一层的原始输入。' }
        })
      }
      if (body.stream === false) {
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content, ...(tool ? { tool_calls: [tool] } : {}) }, finish_reason: tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 10 } })); return
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (delta, finish_reason = null) => response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
      if (tool) send({ tool_calls: [{ index: 0, ...tool }] })
      else { send({ content: content.slice(0, 5) }); await new Promise((resolve) => setTimeout(resolve, 90)); send({ content: content.slice(5) }) }
      send({}, tool ? 'tool_calls' : 'stop')
      response.write('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 15, total_tokens: 45 } }) + '\n\n')
      response.end('data: [DONE]\n\n')
    } catch (error) {
      if (!real && lastPrompt.includes('GROK_X_SMOKE_')) stats.xGrokFixtureError = String(error)
      if (!response.destroyed) { response.writeHead(500); response.end(JSON.stringify({ error: { message: real ? 'Real model request failed' : String(error) } })) }
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { baseUrl: 'http://127.0.0.1:' + server.address().port, snapshot: () => stats, holding: () => held, release: () => releaseHold(),
    close: () => { releaseHold(); server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) } }
}
module.exports = { startDirectModel }
