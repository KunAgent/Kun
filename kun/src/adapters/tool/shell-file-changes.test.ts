import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { TurnItem as TurnItemSchema } from '../../contracts/items.js'
import { makeToolResultItem, makeUserItem } from '../../domain/item.js'
import { finalizeTurnItems } from '../../domain/turn-item-finalization.js'
import { buildPublicItemHistoryPage } from '../../services/item-history-page.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import './local-tool-host.js'
import { createBashLocalTool } from './builtin-bash-tool.js'

it('keeps only files changed during the command and pins them across timeline pages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kun-turn-files-'))
  const workspace = join(root, 'nested')
  const ids = { threadId: 'thread', turnId: 'turn' }
  const context: ToolHostContext = { ...ids, workspace, approvalPolicy: 'auto', sandboxMode: 'workspace-write',
    abortSignal: new AbortController().signal, awaitApproval: async () => 'allow' }
  try {
    await mkdir(workspace)
    execFileSync('git', ['init', '-q'], { cwd: root })
    await writeFile(join(root, 'sibling'), 'outside')
    await writeFile(join(workspace, 'unrelated'), 'dirty')
    await writeFile(join(workspace, '.gitignore'), '*.log\n')
    await writeFile(join(workspace, 'update.cjs'), `const fs = require('node:fs');
      for (let i = 0; i < 192; i++) fs.writeFileSync('image ' + i + '.png', Buffer.from([0,1,2]));
      fs.writeFileSync('noise.log', 'ignored')`)
    const tool = createBashLocalTool()
    const result = await tool.execute({ command: 'node update.cjs' }, context)
    const paths = Array.from({length: 192}, (_, i) => `image ${i}.png`).sort()
    expect(result).toMatchObject({ meta: { shellChangedPaths: paths } })
    expect(JSON.stringify(result.output)).not.toContain('image 1.png')
    const user = makeUserItem({ ...ids, id: 'u', text: 'update' })
    const shell = makeToolResultItem({ ...ids, id: 's', callId: 's', toolName: 'bash', toolKind: 'command_execution', ...result })
    const edits = ['a', 'b', 'c'].map(id => makeToolResultItem({ ...ids, id, callId: id, toolName: 'write',
      toolKind: 'file_change', output: { path: id, changed: id !== 'c' } }))
    const finish = { turnId: ids.turnId, status: 'completed' as const, finishedAt: new Date().toISOString() }
    const finalized = finalizeTurnItems([user, shell, ...edits], finish)
    expect(finalizeTurnItems(finalized, finish)).toBe(finalized)
    const page = buildPublicItemHistoryPage(finalized, { anchorTurnId: 'turn', maxItems: 2, maxBytes: 64000 })
    expect(page.items.map(item => item.id)).toEqual(['u', 'c'])
    expect(TurnItemSchema.parse(page.items[0])).toMatchObject({ turnChangedPaths: [...paths, 'a', 'b'] })
    const noop = await tool.execute({ command: 'node -v' }, context)
    expect(noop.meta?.shellChangedPaths).toBeUndefined()
    let resolve!: (paths?: string[]) => void
    const settled = new Promise<string[] | undefined>(done => { resolve = done })
    const background = createBashLocalTool({ backgroundShellDataDir: root, backgroundShell: {
      onSessionSettled: (_record, changed) => resolve(changed)
    } })
    const started = await background.execute({
      command: `node -e "setTimeout(() => require('node:fs').writeFileSync('late.txt', 'late'), 200)"`,
      background: true
    }, context)
    expect(started.output).toMatchObject({ status: "running" })
    expect(await settled).toEqual(['late.txt'])
  } finally { await rm(root, { recursive: true, force: true }) }
}, 20000)

it('reports restored files but not files made clean by a commit alone', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kun-restore-'))
  const context: ToolHostContext = { threadId: 't', turnId: 'turn', workspace, approvalPolicy: 'auto',
    sandboxMode: 'workspace-write', abortSignal: new AbortController().signal, awaitApproval: async () => 'allow' }
  try {
    execFileSync('git', ['init', '-q'], { cwd: workspace })
    await writeFile(join(workspace, 'file.ts'), 'original')
    execFileSync('git', ['add', 'file.ts'], { cwd: workspace })
    const tool = createBashLocalTool()
    const commit = await tool.execute({ command: 'git -c user.name=Test -c user.email=test@example.com -c core.hooksPath=.git/no-hooks commit --no-gpg-sign -qm initial' }, context)
    expect(commit.isError).not.toBe(true)
    expect(commit.meta?.shellChangedPaths).toBeUndefined()
    await writeFile(join(workspace, 'file.ts'), 'modified')
    const restored = await tool.execute({ command: 'git restore file.ts' }, context)
    expect(restored.isError).not.toBe(true)
    expect(restored.meta?.shellChangedPaths).toEqual(['file.ts'])
  } finally { await rm(workspace, { recursive: true, force: true }) }
}, 20000)

it('retains observed paths on failed foreground and background commands without hiding errors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kun-failed-'))
  const workspace = join(root, 'workspace')
  const ids = { threadId: 't', turnId: 'turn' }
  const context: ToolHostContext = { ...ids, workspace, approvalPolicy: 'auto', sandboxMode: 'workspace-write',
    abortSignal: new AbortController().signal, awaitApproval: async () => 'allow' }
  try {
    await mkdir(workspace)
    execFileSync('git', ['init', '-q'], { cwd: workspace })
    const result = await createBashLocalTool().execute({ command: 'echo updated > file.ts && exit 7' }, context)
    expect(result).toMatchObject({ isError: true, meta: { shellChangedPaths: ['file.ts'] } })
    const user = makeUserItem({ ...ids, id: 'u', text: 'update' })
    const edit = makeToolResultItem({ ...ids, id: 'e', callId: 'e', toolName: 'write', toolKind: 'file_change',
      isError: true, output: { path: 'unwritten' } })
    for (const status of ['completed', 'failed'] as const) {
      const shell = makeToolResultItem({ ...ids, id: 's', callId: 's', toolName: 'bash', toolKind: 'command_execution', status, ...result })
      const items = finalizeTurnItems([user, shell, edit], { turnId: ids.turnId, status: 'failed', finishedAt: new Date().toISOString() })
      expect(items[0]).toMatchObject({ turnChangedPaths: ['file.ts'] })
    }
    let settle!: (value: unknown) => void
    const settled = new Promise(resolve => { settle = resolve })
    const background = createBashLocalTool({ backgroundShellDataDir: root, backgroundShell: {
      onSessionSettled: (record, paths) => settle({ exitCode: record.exitCode, paths })
    } })
    await background.execute({ command: 'echo late > late.txt && exit 7', background: true }, context)
    expect(await settled).toEqual({ exitCode: 7, paths: ['late.txt'] })
  } finally { await rm(root, { recursive: true, force: true }) }
}, 20000)
