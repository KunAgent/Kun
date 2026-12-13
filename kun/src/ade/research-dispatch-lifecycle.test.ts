import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileTopicBriefStore } from '../adapters/file/file-topic-brief-store.js'
import { TopicBriefService } from '../services/topic-brief-service.js'
import type { DispatchRecord } from '../contracts/ade.js'
import { renderAssignment } from './assignment-template.js'
import { QualityVerdicts } from './quality-verdict.js'
import {
  defaultResearchArtifactPath,
  normalizeResearchArtifactPath,
  syncResearchArtifact
} from './research-artifact-sync.js'
import {
  NOW,
  makeHarness,
  turnRecord,
  workerThread,
  setupAdeStores,
  teardownAdeStores,
  workerRecord,
  type AdeStores
} from './manager-controls-test-support.js'

let tempRoot: string | undefined
let stores: AdeStores | undefined

beforeEach(() => {
  delete process.env.KUN_MANAGER_BASE_URL
})

afterEach(async () => {
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
  tempRoot = undefined
  if (stores) await teardownAdeStores(stores)
  stores = undefined
})

describe('research dispatch artifact sync and verdict auto-completion', () => {
  it('validates research artifact paths and rejects traversal or non-markdown paths', () => {
    expect(normalizeResearchArtifactPath('.kun/research/mobile-share.md')).toBe('.kun/research/mobile-share.md')
    expect(normalizeResearchArtifactPath('./.kun/research/2516-plan.MD')).toBe('.kun/research/2516-plan.MD')
    expect(normalizeResearchArtifactPath('.kun/research/../escape.md')).toBeNull()
    expect(normalizeResearchArtifactPath('/etc/passwd.md')).toBeNull()
    expect(normalizeResearchArtifactPath('src/app.ts')).toBeNull()
    expect(normalizeResearchArtifactPath('.kun/research/report.txt')).toBeNull()
    expect(defaultResearchArtifactPath('Mobile Share Proposal', 2516)).toBe('.kun/research/2516-mobile-share-proposal.md')
  })

  it('copies research report atomically from worktree, flags unexpected source edits, and blocks symlinks', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'kun-research-sync-'))
    const sourceRoot = join(tempRoot, 'source')
    const worktreePath = join(tempRoot, 'worktree')
    await mkdir(join(sourceRoot, '.kun', 'research'), { recursive: true })
    await mkdir(join(worktreePath, '.kun', 'research'), { recursive: true })

    await writeFile(join(worktreePath, '.kun/research/mobile-share.md'), '# Mobile Share\n\nOption A recommended.\n')
    const synced = await syncResearchArtifact({
      worktreePath,
      sourceRoot,
      artifactPath: '.kun/research/mobile-share.md',
      changedFiles: ['.kun/research/mobile-share.md', 'src/modified-by-mistake.ts'],
      title: 'Mobile Share'
    })
    expect(synced.synced).toBe(true)
    expect(synced.source).toBe('worktree_file')
    expect(synced.contentVerified).toBe(true)
    expect(synced.unexpectedSourceFiles).toEqual(['src/modified-by-mistake.ts'])
    const copied = await readFile(join(sourceRoot, '.kun/research/mobile-share.md'), 'utf8')
    expect(copied).toContain('Option A recommended.')

    // Fallback materializes summary when worker called submit_result without writing the file.
    const fallback = await syncResearchArtifact({
      worktreePath,
      sourceRoot,
      artifactPath: '.kun/research/fallback-plan.md',
      changedFiles: [],
      title: 'Fallback Research',
      summary: 'Key findings from codebase inspection.'
    })
    expect(fallback.synced).toBe(true)
    expect(fallback.source).toBe('fallback_summary')
    expect(fallback.contentVerified).toBe(false)
    const materialized = await readFile(join(sourceRoot, '.kun/research/fallback-plan.md'), 'utf8')
    expect(materialized).toContain('# Fallback Research')
    expect(materialized).toContain('Key findings from codebase inspection.')

    // Symlinks inside worktree .kun/research are rejected.
    const secretFile = join(tempRoot, 'secret.txt')
    await writeFile(secretFile, 'do-not-copy')
    await symlink(secretFile, join(worktreePath, '.kun/research/link.md'))
    const blocked = await syncResearchArtifact({
      worktreePath,
      sourceRoot,
      artifactPath: '.kun/research/link.md',
      changedFiles: [],
      title: 'Symlink Attempt'
    })
    expect(blocked.synced).toBe(false)
    expect(blocked.error).toContain('symbolic link')
  })

  it('records TopicBrief history but does not close a checkout on legacy sync evidence', async () => {
    stores = await setupAdeStores()
    let seq = 0
    const topicBriefs = new TopicBriefService({
      store: new FileTopicBriefStore({ dataDir: stores.dataDir, nowIso: () => NOW }),
      threadStore: stores.threads,
      ids: { next: (prefix) => `${prefix}_${++seq}` },
      nowIso: () => NOW
    })

    const worker = workerRecord({
      workerId: 'wrk_res',
      taskKind: 'research',
      dispatchIntentId: 'adi_res_1',
      taskWorkspaceId: 'tws_res_1'
    })
    await stores.teams.upsertWorker('thr_mgr', worker)
    await stores.dispatches.create({
      dispatchId: 'dsp_res_1',
      dispatchIntentId: 'adi_res_1',
      teamId: 'thr_mgr',
      workerId: 'wrk_res',
      parentTurnId: 'turn_1',
      title: '调研移动端分享到话题',
      task: '调研 iOS/Android 分享接入方案',
      taskKind: 'research',
      artifactPath: '.kun/research/mobile-share.md',
      mode: 'queue',
      state: 'completed',
      outcome: 'completed',
      verdict: {
        status: 'pending',
        checks: [{ name: 'research-artifact-synced', status: 'passed', source: 'host', detail: '.kun/research/mobile-share.md' }]
      },
      createdAt: NOW,
      updatedAt: NOW
    } as DispatchRecord)

    const { taskWorkspaces } = makeHarness(stores, { workspace: {
      workspaceId: 'tws_res_1', adeOwnership: { kind: 'worker', ownerId: worker.workerId }
    } })
    const refreshSpy = vi.fn(async () => undefined)
    const verdicts = new QualityVerdicts({
      teams: stores.teams,
      dispatches: stores.dispatches,
      topicBriefs,
      taskWorkspaces,
      onVerdictChanged: refreshSpy,
      nowIso: () => NOW
    })

    const res = await verdicts.setVerdict({
      teamId: 'thr_mgr',
      dispatchId: 'dsp_res_1',
      status: 'passed',
      decidedBy: 'manager',
      notes: 'Research report verified.'
    })

    expect(res.ok).toBe(true)
    expect(taskWorkspaces.discard).not.toHaveBeenCalled()
    expect(taskWorkspaces.noteReclaimClosure).not.toHaveBeenCalled()
    expect(refreshSpy).toHaveBeenCalledWith('wrk_res')

    const brief = await topicBriefs.get('thr_mgr')
    expect(brief.recentCompleted).toHaveLength(1)
    expect(brief.recentCompleted[0]).toMatchObject({
      title: '调研移动端分享到话题',
      dispatchIntentId: 'adi_res_1',
      integrated: false
    })
  })

  it.each([true, false])('emits host proof only for an actual copied report (has file: %s)', async (hasFile) => {
    stores = await setupAdeStores()
    tempRoot = await mkdtemp(join(tmpdir(), 'kun-research-terminal-'))
    const path = join(tempRoot, 'worktree')
    const sourceRoot = join(tempRoot, 'source')
    const artifactPath = '.kun/research/report.md'
    const contents = Buffer.from('# Report\r\n\r\nExact content.\r\n')
    await mkdir(sourceRoot)
    await mkdir(join(path, '.kun/research'), { recursive: true })
    if (hasFile) await writeFile(join(path, artifactPath), contents)
    const { lifecycle, verdicts, taskWorkspaces } = makeHarness(stores, { workspace: {
      path, sourceRoot, changedFiles: hasFile ? [artifactPath] : [],
      adeOwnership: { kind: 'worker', ownerId: 'wrk_1' }
    } })
    await stores.teams.upsertWorker('thr_mgr', workerRecord({ taskKind: 'research', taskWorkspaceId: 'tws_1' }))
    await stores.threads.upsert({ ...workerThread(), turns: [turnRecord({ status: 'completed' })] })
    await stores.dispatches.create({
      dispatchId: 'dsp_r', workerId: 'wrk_1', teamId: 'thr_mgr', parentTurnId: 'turn_1', turnId: 'turn_w1',
      title: 'Report', task: 'Research', taskKind: 'research', artifactPath, mode: 'queue', state: 'accepted',
      workerReport: { summary: 'Fallback summary', outcome: 'succeeded', submittedAt: NOW }, createdAt: NOW, updatedAt: NOW
    })
    await lifecycle.handleWorkerTurnTerminal('wrk_1', 'turn_w1', 'completed')
    const completed = await stores.dispatches.get('thr_mgr', 'dsp_r')
    expect(completed?.state).toBe('completed')
    const oid = createHash('sha256').update(`blob ${contents.length}\0`).update(contents).digest('hex')
    expect(completed?.verdict?.checks.some((check) => check.name === 'research-artifact-content-synced' &&
      check.source === 'host' && check.detail === `${artifactPath}\n${oid}`)).toBe(hasFile)
    if (hasFile) expect(await readFile(join(sourceRoot, artifactPath))).toEqual(contents)
    expect((await verdicts.setVerdict({ teamId: 'thr_mgr', dispatchId: 'dsp_r', status: 'passed', decidedBy: 'user' })).ok).toBe(true)
    expect(taskWorkspaces.noteReclaimClosure).toHaveBeenCalledTimes(hasFile ? 1 : 0)
    expect(taskWorkspaces.recordReclaimClosureEvidence).toHaveBeenCalledTimes(hasFile ? 1 : 0)
    if (hasFile) expect(taskWorkspaces.recordReclaimClosureEvidence).toHaveBeenCalledWith('tws_1', { path: artifactPath, oid })
    expect(taskWorkspaces.discard).not.toHaveBeenCalled()
  })

  it('injects the Research Boundary section in renderAssignment for research dispatches', () => {
    const rendered = renderAssignment({
      dispatch: {
        dispatchId: 'dsp_r',
        teamId: 'thr_mgr',
        workerId: 'wrk_r',
        parentTurnId: 'turn_1',
        title: '调研分享能力',
        task: '分析移动端分享入口',
        taskKind: 'research',
        artifactPath: '.kun/research/mobile-share.md',
        mode: 'queue',
        state: 'pending',
        createdAt: NOW,
        updatedAt: NOW
      },
      worker: workerRecord({ workerId: 'wrk_r', taskKind: 'research' }),
      language: 'zh'
    })
    expect(rendered).toContain('## 调研边界')
    expect(rendered).toContain('.kun/research/mobile-share.md')
    expect(rendered).toContain('严禁修改任何业务源码')
  })
})
