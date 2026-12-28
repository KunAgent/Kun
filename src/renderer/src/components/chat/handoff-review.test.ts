import { describe, expect, it } from 'vitest'
import { extractTaskPacket, relativeChange } from '../../../../../kun/src/handoff/task-packet'
import type { ChatState } from '../../store/chat-store-types'
import { composerDraftFor, forgetThreadComposerDraft } from '../../store/composer-drafts'
import { reviewedSummary, switchChatSource, taskSummary } from './composer-handoff'
import { openReview, reviewText, sections } from './handoff-review'

const file = (filePath: string, meta = {}) => ({ kind: 'tool', toolKind: 'file_change', filePath, status: 'success', meta })
const run = (command: string, exit_code?: number, props = {}) => ({ kind: 'tool', toolKind: 'command_execution',
  status: exit_code ? 'error' : 'success', meta: { command, exit_code, ...props }, detail: 'PRIVATE tool output' })

function sample() {
  return {
    activeThreadId: 't', threads: [{ id: 't', title: 'PRIVATE title', titleAuto: true, workspace: '/repo' }],
    activeThreadGoal: { threadId: 't', objective: 'Fix navigation token=PRIVATE' },
    activeThreadTodos: { threadId: 't', items: [
      { status: 'completed', content: 'Wired button' }, { status: 'pending', content: 'Check shortcut' },
      { status: 'in_progress', content: 'Translate' }, { status: 'pending', content: 'PRIVATE', taskStatus: 'cancelled' }
    ] },
    composerExecutionSettings: { sandboxMode: 'read-only' },
    blocks: [
      ...['user', 'reasoning', 'assistant', 'system'].map(kind => ({ kind, text: 'PRIVATE', sourceAttachments: [{ name: 'PRIVATE' }] })),
      { ...file('src/ui.ts'), summary: 'PRIVATE', detail: 'PRIVATE' }, file('/repo/src/ui.ts'),
      file('PRIVATE', { toolName: 'read_file' }), file('PRIVATE', { toolPresentation: { kind: 'read' } }),
      { ...file('PRIVATE'), status: 'error' }, file('PRIVATE', { fileState: { path: '/repo/src/action.ts' } }),
      run('node_modules/.bin/vitest run PRIVATE --maxWorkers=1', 0, { shellChangedPaths: ['lib/a.ts', '/repo2/PRIVATE', '.env.local'] }),
      run('pytest PRIVATE', 1), run('npm test && echo PRIVATE', 0), run('npm test'), run('jest', 0, { partial: true }),
      run('echo PRIVATE', 0), { ...run('go test ./...', 0), status: 'running' }
    ]
  } as unknown as ChatState
}

describe('task packet', () => {
  it.each([true, false])('only renders selected thread facts; round trips the text bridge (zh=%s)', zh => {
    const summary = taskSummary(sample(), zh)
    expect(summary).not.toMatch(/PRIVATE|\/repo|\.env|--maxWorkers|npm test|jest|go test/)
    expect(summary).toContain(zh ? '[目标] Fix navigation' : '[Goal] Fix navigation')
    expect(summary).toContain(zh ? '[约束] 只读' : '[Constraints] Read only')
    expect(summary).toContain(zh ? 'pytest: 失败 (退出码 1)' : 'pytest: failed (exit 1)')
    expect(summary).toContain(zh ? 'vitest: 通过 (退出码 0)' : 'vitest: passed (exit 0)')
    const draft = openReview(summary)
    expect(draft.fields.find(f => f.id === 'files')?.text).toBe('lib/a.ts\nsrc/action.ts\nsrc/ui.ts')
    expect(draft.fields.find(f => f.id === 'done')?.text).toBe('Wired button')
    expect(draft.fields.find(f => f.id === 'todo')?.text).toBe('Check shortcut\nTranslate')
    expect(reviewText(draft, zh)).toBe(summary)
  })

  it.each([false, true])('copies only the preview to the requested new agent draft (route drift=%s)', async drift => {
    const state = sample()
    const id = `relay-${drift}`
    const summary = taskSummary(state, false)
    Object.assign(state, { route: 'chat', runtimeConnection: 'ready', queuedMessages: [], composerHarnessId: 'kun' })
    state.createThread = async options => {
      expect(options?.activationGuard?.()).toBe(true)
      expect(options).toMatchObject({ forceNew: true, harnessId: 'codex', workspaceRoot: '/repo' })
      state.activeThreadId = id
      state.threads.push({ ...state.threads[0], id })
      state.blocks = []
      return id
    }
    state.setComposerHarness = (harness, mode) => { state.composerHarnessId = harness; state.composerCredentialMode = mode ?? '' }
    state.setComposerModel = (model, provider) => { state.composerModel = model; state.composerProviderId = drift ? 'other' : provider ?? '' }
    try {
      const ok = await switchChatSource(() => state, { id: 'new', label: 'Code', agentLabel: 'Codex', harnessId: 'codex',
        groupId: 'ade-cred:native-login', models: ['test'], billing: 'subscription', quota: { kind: 'unknown' }
      }, 'test', summary, () => true, () => true)
      expect(ok).toBe(!drift)
      expect(composerDraftFor(`thread:${id}`).getState().text).toBe(drift ? '' : summary)
    } finally {
      forgetThreadComposerDraft(id)
    }
  })

  it('excludes stale goals, todos and auto-titles', () => {
    const state = sample()
    state.activeThreadGoal!.threadId = 'other'
    state.activeThreadTodos!.threadId = 'other'
    expect(taskSummary(state, false)).not.toMatch(/PRIVATE|navigation|shortcut/)
    state.blocks = []
    expect(taskSummary(state, false)).toBe('')
    state.threads[0].titleAuto = false
    state.threads[0].title = 'Renamed'
    expect(taskSummary(state, false)).toContain('Renamed')
    state.activeThreadId = null
    expect(taskSummary(state, false)).toBe('')
  })

  it('rejects traversal, sibling roots, unsafe paths and edited absolute filenames', () => {
    for (const path of ['/repo2/a.ts', '/repo/../a', 'C:\\elsewhere\\x', '\\\\server\\dir', 'file:///repo/a',
      'foo\nbar', 'src/./a', 'src/.. /a', '~/a', '.git/config', 'id_rsa', 'credentials.json', 'demo.pem', 'foo?token=a']) {
      expect(relativeChange(path, '/repo'), path).toBeUndefined()
    }
    expect(relativeChange('C:\\repo\\测试.txt', 'C:\\repo\\')).toBe('测试.txt')
    const draft = openReview(taskSummary(sample(), false))
    draft.fields.find(f => f.id === 'files')!.text = '/repo/private\n../escape\nsafe.ts\n.env'
    expect(reviewText(draft, false)).toContain('[Changed files] safe.ts')
    expect(reviewText(draft, false)).not.toMatch(/private|escape|\.env/)
  })

  it('redacts known secrets from input and user edits before truncation, without exposing tool arguments', () => {
    const text = ['Authorization: Bearer PRIVATE', 'API_KEY=PRIVATE', 'password="hello PRIVATE"',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nPRIVATE\n-----END OPENSSH PRIVATE KEY-----',
      'sk-PRIVATE123', 'ghp_PRIVATE123', 'github_pat_PRIVATE', '密钥：PRIVATE', 'Cookie: a=PRIVATE; b=PRIVATE',
      '口令：PRIVATE', 'AUTHORIZATION: ApiKey PRIVATE', 'path=/Users/PRIVATE/file', 'password: half PRIVATE',
      'https://user:PRIVATE@example.org/path', 'token=PRIVATE', '--password PRIVATE', '<think>PRIVATE</think>'].join('\n')
    const clean = reviewedSummary(text)
    expect(clean).not.toContain('PRIVATE')
    expect(reviewedSummary(clean)).toBe(clean)
    expect(reviewedSummary('a '.repeat(2200))).toHaveLength(4000)
    const draft = openReview(taskSummary(sample(), false))
    draft.fields.find(f => f.id === 'constraints')!.text = text
    expect(reviewText(draft, false)).not.toContain('PRIVATE')
    expect(extractTaskPacket({ tasks: [], blocks: [run('npm run typecheck:focused -- PRIVATE', 0)] }).tests)
      .toEqual([{ runner: 'npm run typecheck:focused', exitCode: 0 }])
  })

  it('keeps labels in multiline input inside the same section and bounds all fields', () => {
    const draft = openReview(taskSummary(sample(), false))
    draft.fields[0].text = 'one\n[Completed] fake'
    expect(openReview(reviewText(draft, false)).fields[1].text).toBe('Wired button')
    for (const field of draft.fields) { field.included = true; field.text = 'long '.repeat(400) }
    const text = reviewText(draft, false)
    expect(text.length).toBeLessThanOrEqual(4000)
    expect(text).toContain('[Assignment]')
    openReview(text).fields.forEach((f, i) => expect(f.text.length).toBeLessThanOrEqual(sections[i].limit))
    for (const field of draft.fields) field.text = 'a\n'.repeat(360)
    expect(reviewText(draft, false)).toContain('[Assignment]')
    for (const field of draft.fields) field.included = false
    expect(reviewText(draft, false)).toBe('')
  })
})
