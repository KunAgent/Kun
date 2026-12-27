'use strict'

const { createServer } = require('node:http')
const { readFile } = require('node:fs/promises')
const { roomsHarnessModelResponse, roomsHarnessDiscoveryRoute } = require('./smoke-rooms-harness-fixture.cjs')

/** Offline responses still exercise the real loop, tool admission, and worker host. */
async function startModelFixture(model, options = {}) {
  const counters = { requests: 0, workerCreates: 0, workerWrites: 0, workerMessages: 0 }
  const observations = []
  const server = createServer(async (request, response) => {
    // A tiny hot-reload fixture. Serve only these two known test styles, never
    // arbitrary paths or workspace text. The script does not mutate the file.
    if (options.canvasStyle && request.method === 'GET' && request.url === '/v1/canvas-preview.css') {
      const css = await readFile(options.canvasStyle, 'utf8').catch(() => '')
      response.writeHead(200, { 'content-type': 'text/css', 'cache-control': 'no-store' })
      response.end(/^#details \{ width: (?:156|112)px; height: 48px; \}\n$/u.test(css) ? css : '')
      return
    }
    if (options.canvasStyle && request.method === 'GET' && request.url === '/v1/canvas-control') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(`<!doctype html><meta charset="utf-8"><title>Canvas review</title>
        <style>body {font:16px system-ui;margin:24px}button{padding:8px;font:inherit}output{display:block;padding:12px 0}</style>
        <style id="preview">#details { width: 156px; height: 48px; }</style>
        <h2>Component preview</h2><button type="button" id="details">Show more</button><output>Count 0</output>
        <input type="password" value="fixture-private-input"><p hidden>fixture-hidden-neighbour</p>
        <script>let n=0;document.querySelector('button').onclick=()=>{document.querySelector('output').textContent='Count '+(++n)}
        const style = document.getElementById('preview')
        async function refresh() {
          try {
            const css = await (await fetch('/v1/canvas-preview.css')).text()
            if (css && style.textContent !== css) style.textContent = css
          } catch { return }
          if (!style.textContent.includes('112px')) setTimeout(refresh, 150)
        }
        refresh().catch(() => {})</script>`)
      return
    }
    if (request.method === 'GET' && /\/models(?:\?|$)/u.test(request.url ?? '')) {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model' }] }))
      return
    }
    if (request.method !== 'POST' || !/\/chat\/completions$/u.test(request.url ?? '')) {
      response.writeHead(404); response.end(); return
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    counters.requests += 1
    const messages = body.messages ?? []
    const text = messages.filter((entry) => entry.role === 'user')
      .map((entry) => typeof entry.content === 'string' ? entry.content : JSON.stringify(entry.content ?? '')).join('\n')
    const supports = (name) => (body.tools ?? []).some((tool) => tool.function?.name === name)
    const completed = (id) => messages.some((entry) => entry.tool_call_id === id)
    const observation = { model: body.model,
      tools: (body.tools ?? []).map((tool) => tool.function?.name).filter(Boolean),
      createMarker: text.includes('[ade-smoke-create-worker]'),
      workerMarker: text.includes('[ade-smoke-worker-file]'),
      followupMarker: text.includes('[ade-smoke-worker-message]') }
    observations.push(observation)
    let message = { role: 'assistant', content: 'Done.' }
    const call = (id, name, args) => ({ role: 'assistant', content: null,
      tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
    const rooms = options.workspaceRoot ? roomsHarnessModelResponse({ text, messages, supports, completed, call, workspaceRoot: options.workspaceRoot }) : null
    const marker = [...text.matchAll(/\[canvas-check-(\w+)\]/gu)].at(-1)?.[1]
    if (text.includes('[canvas-receipt-review]')) {
      const isolated = /已派发|dispatched/iu.test(text) && !/never-forward|canvas-check|Fixture one|see-one|tabId|sessionId|approved|Count 1/u.test(text)
      message.content = isolated ? 'Fixture received only the selected receipt' : 'Unexpected session context'
    } else if (text.includes('[canvas-file-review]')) {
      observation.file = { newest: text.includes('approved'), stale: text.includes('replaced') || text.includes('obsolete') }
      message.content = observation.file.newest && !observation.file.stale ? 'Fixture received approved revision' : 'Unexpected file version'
    } else if (marker && supports('browser_use')) {
      const snapshotId = `see-${marker}`
      const clickId = `act-${marker}`
      const verifyId = `check-${marker}`
      const read = id => {
        const raw = messages.find(m => m.tool_call_id === id)?.content
        try { return typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return {} }
      }
      const observed = read(snapshotId)
      const snapshot = observed?.snapshot
      const node = snapshot?.nodes?.find(item => item.name === 'Show more' && item.ref)
      const click = read(clickId)
      const checked = read(verifyId)
      observation.canvas = { marker, code: observed?.code, clicked: click?.code, verified: checked?.code,
        count: checked?.snapshot?.nodes?.find(item => item.role === 'status')?.name,
        sensitive: /fixture-(?:private-input|hidden-neighbour)/u.test(JSON.stringify(messages)) }
      if (!completed(snapshotId)) message = call(snapshotId, 'browser_use', { action: 'snapshot' })
      else if (marker === 'resize' && options.canvasStyle) {
        const path = 'canvas-preview.css'
        // Depend on actual read and snapshot results. The test must fail if
        // the renderer sent only a URL, if edit was refused or hot reload failed.
        // Prior snapshots are intentionally redacted after the next tool. Keep
        // only the first rounded CSS width, never a ref or an old snapshot.
        const initial = observations.find(o => o.canvas?.resize)?.canvas.resize
        const before = initial?.before ?? Math.round(node?.rect?.width)
        const updated = checked?.snapshot?.nodes?.find(item => item.name === 'Show more' && item.role === 'button')
        const after = updated && Math.round(updated.rect.width)
        const input = messages.filter(m => m.role === 'user').at(-1)?.content
        const matched = /(?:候选|Candidate): button · Show more/u.test(JSON.stringify(input))
        observation.canvas.resize = { matched, before, after }
        if (!matched || before !== 156) message.content = 'Missing annotated control'
        else if (!completed('css-read')) message = call('css-read', 'read', { path })
        else if (!completed('css-edit')) {
          const source = messages.find(m => m.tool_call_id === 'css-read')?.content
          if (!JSON.stringify(source ?? '').includes('width: 156px')) message.content = 'Missing fixture source'
          else message = call('css-edit', 'edit', { path, oldText: 'width: 156px', newText: 'width: 112px' })
        } else if (!completed(verifyId)) {
          await new Promise(resolve => setTimeout(resolve, 500))
          message = call(verifyId, 'browser_use', { action: 'snapshot' })
        } else message.content = `Fixture resize: ${before}px to ${after}px`
      } else if (node && !completed(clickId)) {
        const { sessionId, tabId, documentGeneration, origin, sanitizedUrl } = snapshot
        message = call(clickId, 'browser_use', { action: 'click', ref: node.ref,
          expectedTarget: { sessionId, tabId, documentGeneration, origin, sanitizedUrl, role: node.role, name: node.name } })
      } else if (click?.code === 'dispatched' && !completed(verifyId)) message = call(verifyId, 'browser_use', { action: 'snapshot' })
      else message.content = `Fixture ${marker}: ${observation.canvas.count || click?.code || observed?.code || 'no snapshot'}`
    } else if (rooms) message = rooms
    else if (text.includes('[ade-smoke-create-worker]') && supports('worker_create') && !completed('smoke-worker-create')) {
      counters.workerCreates += 1
      message = call('smoke-worker-create', 'worker_create', {
        label: 'Smoke worker',
        task: '[ade-smoke-worker-file] Create smoke-worker.txt with the text "Worker smoke ready" and finish.',
        agent: { harnessId: 'kun', providerId: 'deepseek', model: body.model, credentialMode: 'provider' },
        workspace: { isolation: 'worktree', startFrom: { kind: 'current-head' } },
        lifecycle: 'persistent'
      })
    } else if (text.includes('[ade-smoke-worker-file]') && !supports('worker_create') && supports('write') && !completed('smoke-worker-write')) {
      counters.workerWrites += 1
      message = call('smoke-worker-write', 'write', { path: 'smoke-worker.txt', content: 'Worker smoke ready\n' })
    } else if (text.includes('[task-smoke-suggest]') && supports('suggest_tasks') && !completed('task-smoke-suggest')) {
      counters.taskSuggestions = (counters.taskSuggestions ?? 0) + 1
      message = call('task-smoke-suggest', 'suggest_tasks', { reason: 'Three independent pieces.', tasks: [
        { title: 'Drop the dead raw_messages column', area: 'backend · kun/src/sessions',
          goal: '[task-smoke-session] Remove the column and report back.', scope: ['Add a migration'], done: ['Merge under 300 ms'] },
        { title: 'Cache session scans', area: 'backend', goal: '[task-smoke-session] Narrow signature invalidation.', worktree: false },
        { title: 'Trim first-paint requests', area: 'frontend', goal: '[task-smoke-session] One request on first paint.', worktree: false }
      ] })
    } else if (text.includes('[roster-smoke-child]')) {
      observation.rosterChild = true
      observation.rolePrompt = JSON.stringify(messages).includes('ROSTER-SMOKE-ROLE-PROMPT')
      message.content = 'Review finished: baseline.txt is fine.'
    } else if (text.includes('[roster-smoke-delegate]') && supports('delegate_task') && !completed('roster-smoke-delegate')) {
      observation.rosterDelegate = true
      observation.delegationBlock = JSON.stringify(messages).includes('Hand the work these roles own')
      message = call('roster-smoke-delegate', 'delegate_task', {
        label: 'Repo review', profile: 'repo-reviewer', prompt: '[roster-smoke-child] Review baseline.txt and report.'
      })
    } else if (text.includes('[roster-smoke-delegate]')) {
      observation.rosterParentFinal = true
      message.content = 'The repo reviewer finished the review.'
    } else if (text.includes('[task-smoke-session]')) {
      counters.taskSessions = (counters.taskSessions ?? 0) + 1
      message.content = 'Task finished: the change is in place and verified with the smoke fixture.'
    } else if (text.includes('[ade-smoke-worker-message]')) {
      counters.workerMessages += 1
      message.content = 'Worker follow-up received.'
    }
    observation.responseTools = (message.tool_calls ?? []).map((tool) => tool.function.name)
    observation.roomsHarnessDiscoverySucceeded = Boolean(roomsHarnessDiscoveryRoute(messages))
    const discovery = messages.find((entry) => entry.role === 'tool' && entry.tool_call_id === 'rooms-harness-discover')
    if (discovery) {
      try { observation.roomsHarnessDiscovery = JSON.parse(discovery.content) }
      catch { observation.roomsHarnessDiscovery = { error: 'Invalid fixture discovery JSON' } }
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ id: 'ade-smoke', object: 'chat.completion', created: 1,
      model: body.model ?? model, choices: [{ index: 0, message,
        finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`
  return { baseUrl, snapshot: () => ({ kind: 'offline-tool-fixture', baseUrl, ...counters, observations }),
    close: () => new Promise((resolve) => server.close(resolve)) }
}

module.exports = { startModelFixture }
