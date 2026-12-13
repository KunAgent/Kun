import { afterEach, describe, expect, it } from 'vitest'
import { ExtensionJobService } from './extension-job-service.js'
import { ExtensionMediaFfmpegError } from './extension-media-ffmpeg-service.js'
import { ExtensionMediaJobService } from './extension-media-job-service.js'
import { ExtensionMediaProcessError } from './extension-media-process-service.js'
import {
  cleanupMediaJobTestRoots,
  createMediaJobFixture,
  deferred
} from './extension-media-job-service.test-support.js'

afterEach(cleanupMediaJobTestRoots)

describe('ExtensionMediaJobService', () => {
  it('rolls back an interrupted FFmpeg transaction before fencing restart recovery', async () => {
      const test = await createMediaJobFixture()
      const request = {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_abcdefghijklmnop' },
        outputs: { video: 'media_qrstuvwxyz12345' },
        scheduling: {
          priority: 'background' as const,
          maxAttempts: 3 as const,
          retryBaseDelayMs: 250
        },
        metadata: {
          derivedKind: 'proxy',
          pinnedRevision: 7
        }
      }
      const created = await test.jobs.createJob({
        owner: {
          extensionId: test.principal.extensionId,
          extensionVersion: test.principal.extensionVersion,
          workspaceId: test.workspaceId
        },
        workspaceRoot: test.workspace,
        kind: 'media.ffmpeg',
        kindSchemaVersion: 1,
        initiatingOperation: 'media.startFfmpegJob',
        permissionsSnapshot: [...test.principal.permissions],
        checkpoint: { schemaVersion: 1, data: request }
      })
      const timestamp = new Date().toISOString()
      await test.store.mutate(created.snapshot.id, (record) => ({
        snapshot: {
          ...record.snapshot,
          state: 'running',
          executionAttempt: 1,
          startedAt: timestamp,
          updatedAt: timestamp
        },
        event: { type: 'state' }
      }))

      const recoveredJobs = new ExtensionJobService({ store: test.store })
      const recoveredAdapter = new ExtensionMediaJobService({
        jobs: recoveredJobs,
        ffmpeg: test.ffmpeg as never,
        media: test.media as never,
        artifacts: test.artifacts as never
      })
      await expect(recoveredJobs.initialize()).resolves.toMatchObject({ interrupted: 1 })
      expect(test.ffmpeg.rollbackInterruptedTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          extensionId: test.principal.extensionId,
          workspaceRoots: [test.workspace]
        }),
        request,
        created.snapshot.id
      )
      expect(await test.store.get(created.snapshot.id)).toMatchObject({
        state: 'interrupted',
        error: { code: 'JOB_RECOVERY_UNSAFE' }
      })
      recoveredAdapter.dispose()
    })

  it('rolls back an orphaned FFmpeg transaction before completing recovered cancellation', async () => {
      const test = await createMediaJobFixture()
      const request = {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_abcdefghijklmnop' },
        outputs: { video: 'media_qrstuvwxyz12345' }
      }
      const created = await test.jobs.createJob({
        owner: {
          extensionId: test.principal.extensionId,
          extensionVersion: test.principal.extensionVersion,
          workspaceId: test.workspaceId
        },
        workspaceRoot: test.workspace,
        kind: 'media.ffmpeg',
        kindSchemaVersion: 1,
        initiatingOperation: 'media.startFfmpegJob',
        permissionsSnapshot: [...test.principal.permissions],
        checkpoint: { schemaVersion: 1, data: request }
      })
      const timestamp = new Date().toISOString()
      await test.store.mutate(created.snapshot.id, (record) => ({
        snapshot: {
          ...record.snapshot,
          state: 'running',
          executionAttempt: 1,
          startedAt: timestamp,
          updatedAt: timestamp,
          cancelRequestedAt: timestamp
        },
        cancellationReason: 'runtime_shutdown',
        event: { type: 'cancellation-requested' }
      }))

      const recoveredJobs = new ExtensionJobService({ store: test.store })
      const recoveredAdapter = new ExtensionMediaJobService({
        jobs: recoveredJobs,
        ffmpeg: test.ffmpeg as never,
        media: test.media as never,
        artifacts: test.artifacts as never
      })
      await expect(recoveredJobs.initialize()).resolves.toMatchObject({ cancelled: 1 })
      expect(test.ffmpeg.rollbackInterruptedTransaction).toHaveBeenCalledWith(
        expect.any(Object),
        request,
        created.snapshot.id
      )
      expect(await test.store.get(created.snapshot.id)).toMatchObject({ state: 'cancelled' })
      recoveredAdapter.dispose()
    })

  it('reconciles private output and artifact state for already-terminal jobs', async () => {
      const test = await createMediaJobFixture()
      const request = {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_abcdefghijklmnop' },
        outputs: { video: 'media_qrstuvwxyz12345' }
      }
      const createTerminal = async (state: 'completed' | 'interrupted') => {
        const created = await test.jobs.createJob({
          owner: {
            extensionId: test.principal.extensionId,
            extensionVersion: test.principal.extensionVersion,
            workspaceId: test.workspaceId
          },
          workspaceRoot: test.workspace,
          kind: 'media.ffmpeg',
          kindSchemaVersion: 1,
          initiatingOperation: 'media.startFfmpegJob',
          permissionsSnapshot: [...test.principal.permissions],
          checkpoint: { schemaVersion: 1, data: request }
        })
        const timestamp = new Date().toISOString()
        const result = { schemaVersion: 1 as const, generatedArtifacts: [] }
        const error = {
          code: 'TEST_INTERRUPTED',
          message: 'Simulated prior runtime interruption',
          retryable: true,
          category: 'internal' as const
        }
        await test.store.mutate(created.snapshot.id, (record) => ({
          snapshot: {
            ...record.snapshot,
            state,
            executionAttempt: 1,
            startedAt: timestamp,
            updatedAt: timestamp,
            terminalAt: timestamp,
            ...(state === 'completed' ? { result } : { error })
          },
          event: state === 'completed'
            ? { type: 'completed', result }
            : { type: 'interrupted', error }
        }))
        return created.snapshot.id
      }
      const completedJobId = await createTerminal('completed')
      const interruptedJobId = await createTerminal('interrupted')

      const recoveredJobs = new ExtensionJobService({ store: test.store })
      const recoveredAdapter = new ExtensionMediaJobService({
        jobs: recoveredJobs,
        ffmpeg: test.ffmpeg as never,
        media: test.media as never,
        artifacts: test.artifacts as never
      })
      await expect(recoveredJobs.initialize()).resolves.toEqual({
        queued: 0,
        deferred: 0,
        resumed: 0,
        cancelled: 0,
        interrupted: 0
      })
      expect(test.ffmpeg.commitRecoveredTransaction).toHaveBeenCalledWith(
        expect.any(Object),
        request,
        completedJobId
      )
      expect(test.ffmpeg.rollbackInterruptedTransaction).toHaveBeenCalledWith(
        expect.any(Object),
        request,
        interruptedJobId
      )
      expect(test.artifacts.discardUncommittedJobArtifactsByJob).toHaveBeenCalledWith(
        expect.any(Object),
        interruptedJobId
      )
      recoveredAdapter.dispose()
    })

  it('runs FFmpeg as a durable job, post-probes output, and publishes artifacts', async () => {
      const test = await createMediaJobFixture()
      const reference = await test.adapter.start(test.principal, {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_abcdefghijklmnop' },
        outputs: { video: 'media_qrstuvwxyz12345' },
        idempotencyKey: 'render-revision-1'
      })
      await test.jobs.waitForIdle(reference.jobId)
      const snapshot = await test.store.get(reference.jobId)
      expect(snapshot).toMatchObject({
        kind: 'media.ffmpeg',
        state: 'completed',
        result: {
          data: { outputs: [{ mediaHandleId: 'media_123456789012' }] },
          generatedArtifacts: [{
            artifactId: 'artifact_1234567890',
            width: 1920,
            height: 1080,
            durationMicros: 1_500_000
          }]
        }
      })
      expect(test.media.probe).toHaveBeenCalledWith(
        expect.objectContaining({ extensionId: 'kun.video-editor' }),
        'media_123456789012',
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
      expect(test.artifacts.createMany).toHaveBeenCalledWith(
        expect.any(Object),
        [expect.objectContaining({
            workspaceId: test.workspaceId,
            width: 1920,
            height: 1080,
            durationMicros: 1_500_000,
            provenance: { jobId: reference.jobId, operation: 'media.startFfmpegJob' }
          })]
      )
      expect(snapshot?.workspaceId).toBe(test.workspaceId)
      expect((await test.store.getStored(reference.jobId))?.workspaceRoot).toBe(test.workspace)
      expect(JSON.stringify({
        snapshot,
        replay: await test.store.replay(reference.jobId)
      })).not.toContain(test.workspace)
      expect(test.ffmpeg.executeTransaction).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceRoots: [test.workspace] }),
        expect.any(Object),
        expect.any(Object)
      )
    })

  it('runs opted-in media jobs through a real priority/FIFO concurrency gate', async () => {
      const test = await createMediaJobFixture({ maxConcurrent: 1 })
      const blockerStarted = deferred<void>()
      const releaseBlocker = deferred<void>()
      const order: string[] = []
      test.ffmpeg.executeTransaction.mockImplementation(async (_principal, request) => {
        const marker = String(request.metadata.marker)
        order.push(marker)
        if (marker === 'active-user') {
          blockerStarted.resolve()
          await releaseBlocker.promise
        }
        return test.transactionFor()
      })
      const request = (marker: string, priority: 'background' | 'user' | 'export') => ({
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: `media_source_${marker.replaceAll('-', '_')}_0001` },
        outputs: { video: `media_output_${marker.replaceAll('-', '_')}_0001` },
        metadata: { marker },
        scheduling: { priority, maxAttempts: 1, retryBaseDelayMs: 25 },
        idempotencyKey: marker
      })

      const active = await test.adapter.start(test.principal, request('active-user', 'user'))
      await blockerStarted.promise
      const background = await test.adapter.start(test.principal, request('queued-background', 'background'))
      const exporting = await test.adapter.start(test.principal, request('queued-export', 'export'))
      expect(order).toEqual(['active-user'])

      releaseBlocker.resolve()
      await Promise.all([
        test.jobs.waitForIdle(active.jobId),
        test.jobs.waitForIdle(background.jobId),
        test.jobs.waitForIdle(exporting.jobId)
      ])
      expect(order).toEqual(['active-user', 'queued-export', 'queued-background'])
    })

  it('cancels work while it waits in the runtime scheduler queue', async () => {
      const test = await createMediaJobFixture({ maxConcurrent: 1 })
      const blockerStarted = deferred<void>()
      const releaseBlocker = deferred<void>()
      test.ffmpeg.executeTransaction.mockImplementation(async (_principal, request) => {
        if (request.metadata.marker === 'blocker') {
          blockerStarted.resolve()
          await releaseBlocker.promise
        }
        return test.transactionFor()
      })
      const start = (marker: string, priority: 'user' | 'background') => test.adapter.start(test.principal, {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: `media_source_${marker}_00000001` },
        outputs: { video: `media_output_${marker}_00000001` },
        metadata: { marker },
        scheduling: { priority, maxAttempts: 1, retryBaseDelayMs: 25 }
      })
      const blocker = await start('blocker', 'user')
      await blockerStarted.promise
      const queued = await start('queued', 'background')

      await expect(test.jobs.cancel({
        extensionId: test.principal.extensionId,
        workspaceIds: [test.workspaceId]
      }, queued.jobId)).resolves.toMatchObject({
        accepted: true,
        snapshot: { state: 'cancelled' }
      })
      expect(test.ffmpeg.executeTransaction).toHaveBeenCalledTimes(1)
      releaseBlocker.resolve()
      await test.jobs.waitForIdle(blocker.jobId)
    })

  it('retries only explicit transient process failures and cancellation interrupts backoff', async () => {
      const retryDelays: number[] = []
      const retried = await createMediaJobFixture({
        retryDelay: async (delayMs, signal) => {
          signal.throwIfAborted()
          retryDelays.push(delayMs)
        }
      })
      retried.ffmpeg.executeTransaction
        .mockRejectedValueOnce(new ExtensionMediaProcessError(
          'process_timeout',
          'Temporary process timeout',
          true
        ))
        .mockImplementationOnce(async () => retried.transactionFor())
      const retriedReference = await retried.adapter.start(retried.principal, {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_transient_source_0001' },
        outputs: { video: 'media_transient_output_0001' },
        scheduling: { priority: 'interactive', maxAttempts: 3, retryBaseDelayMs: 50 }
      })
      await retried.jobs.waitForIdle(retriedReference.jobId)
      expect(await retried.store.get(retriedReference.jobId)).toMatchObject({ state: 'completed' })
      expect(retried.ffmpeg.executeTransaction).toHaveBeenCalledTimes(2)
      expect(retryDelays).toEqual([50])

      const nonTransient = await createMediaJobFixture({ retryDelay: async () => undefined })
      nonTransient.ffmpeg.executeTransaction.mockRejectedValueOnce(
        new ExtensionMediaFfmpegError('process_failed', 'Unknown FFmpeg exit')
      )
      const failedReference = await nonTransient.adapter.start(nonTransient.principal, {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_nontransient_source_01' },
        outputs: { video: 'media_nontransient_output_01' },
        scheduling: { priority: 'interactive', maxAttempts: 3, retryBaseDelayMs: 50 }
      })
      await nonTransient.jobs.waitForIdle(failedReference.jobId)
      expect(await nonTransient.store.get(failedReference.jobId)).toMatchObject({ state: 'failed' })
      expect(nonTransient.ffmpeg.executeTransaction).toHaveBeenCalledTimes(1)

      const backoffStarted = deferred<void>()
      const backingOff = await createMediaJobFixture({
        retryDelay: async (_delayMs, signal) => {
          backoffStarted.resolve()
          await new Promise<void>((_resolve, reject) => {
            const abort = () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }))
            if (signal.aborted) abort()
            else signal.addEventListener('abort', abort, { once: true })
          })
        }
      })
      backingOff.ffmpeg.executeTransaction.mockRejectedValueOnce(
        new ExtensionMediaProcessError('process_timeout', 'Temporary process timeout', true)
      )
      const backingOffReference = await backingOff.adapter.start(backingOff.principal, {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_backoff_source_00001' },
        outputs: { video: 'media_backoff_output_00001' },
        scheduling: { priority: 'background', maxAttempts: 3, retryBaseDelayMs: 50 }
      })
      await backoffStarted.promise
      await expect(backingOff.jobs.cancel({
        extensionId: backingOff.principal.extensionId,
        workspaceIds: [backingOff.workspaceId]
      }, backingOffReference.jobId)).resolves.toMatchObject({ snapshot: { state: 'cancelled' } })
      expect(backingOff.ffmpeg.executeTransaction).toHaveBeenCalledTimes(1)
    })

  it('binds idempotent deduplication to complete handles, metadata, and scheduling', async () => {
      const test = await createMediaJobFixture()
      const base = {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_dedupe_source_000001' },
        outputs: { video: 'media_dedupe_output_000001' },
        metadata: {
          projectId: 'project-dedupe',
          pinnedRevision: 7,
          derivedKind: 'preview',
          sourceFingerprint: 'a'.repeat(64)
        },
        scheduling: { priority: 'interactive' as const, maxAttempts: 2 as const, retryBaseDelayMs: 50 },
        idempotencyKey: 'friendly-derived-preview-key'
      }
      const first = await test.adapter.start(test.principal, base)
      const duplicate = await test.adapter.start(test.principal, structuredClone(base))
      const changedRevision = await test.adapter.start(test.principal, {
        ...base,
        metadata: { ...base.metadata, pinnedRevision: 8 }
      })
      expect(duplicate.jobId).toBe(first.jobId)
      expect(changedRevision.jobId).not.toBe(first.jobId)
      await Promise.all([
        test.jobs.waitForIdle(first.jobId),
        test.jobs.waitForIdle(changedRevision.jobId)
      ])
      expect(await test.store.list()).toHaveLength(2)
    })
})
