import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MediaProbeResult } from '@kun/extension-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { extensionWorkspaceKey } from '../extensions/paths.js'
import type { ExtensionPrincipal } from './extension-agent-service.js'
import { ExtensionArtifactService } from './extension-artifact-service.js'
import { ExtensionJobService } from './extension-job-service.js'
import { ExtensionJobStore } from './extension-job-store.js'
import { ExtensionMediaFfmpegService } from './extension-media-ffmpeg-service.js'
import { ExtensionMediaHandleService } from './extension-media-handle-service.js'
import { ExtensionMediaJobService } from './extension-media-job-service.js'
import {
  cleanupMediaJobTestRoots,
  createMediaJobFixture,
  deferred,
  trackMediaJobTestRoot
} from './extension-media-job-service.test-support.js'

afterEach(cleanupMediaJobTestRoots)

async function transactionalFixture(options: {
  probe?: (handleId: string, signal: AbortSignal) => Promise<MediaProbeResult>
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'kun-media-job-transaction-'))
  trackMediaJobTestRoot(root)
  const workspace = join(root, 'workspace')
  const exportsDirectory = join(workspace, 'exports')
  const targetPath = join(exportsDirectory, 'final.mp4')
  await mkdir(exportsDirectory, { recursive: true })
  await writeFile(join(workspace, 'source.mp4'), 'source-video')
  await writeFile(targetPath, 'sentinel-original')
  const principal: ExtensionPrincipal = {
    extensionId: 'kun.video-editor',
    extensionVersion: '1.1.0',
    permissions: [
      'jobs.manage',
      'media.read',
      'media.process',
      'media.export',
      'workspace.read',
      'workspace.write'
    ],
    workspaceRoots: [workspace],
    workspaceTrusted: true
  }
  const handles = new ExtensionMediaHandleService({ dataDir: join(root, 'data') })
  const source = await handles.register(principal, {
    workspaceRoot: workspace,
    path: 'source.mp4',
    mode: 'read',
    source: 'workspace',
    mimeType: 'video/mp4'
  })
  const output = await handles.register(principal, {
    workspaceRoot: workspace,
    path: 'exports/final.mp4',
    mode: 'write',
    source: 'workspace',
    mimeType: 'video/mp4'
  })
  const processService = {
    async runFfmpegForCore(
      _principal: ExtensionPrincipal,
      args: string[],
      runOptions: { signal?: AbortSignal; onProgressChunk?: (chunk: Buffer) => void }
    ) {
      runOptions.signal?.throwIfAborted()
      await writeFile(args.at(-1)!, 'replacement-video')
      runOptions.onProgressChunk?.(Buffer.from('progress=end\n'))
      return { exitCode: 0 }
    }
  }
  const ffmpeg = new ExtensionMediaFfmpegService({
    handleService: handles,
    processService: processService as never
  })
  const artifacts = new ExtensionArtifactService({
    dataDir: join(root, 'data'),
    handleService: handles
  })
  const media = {
    probe: vi.fn(async (
      _principal: ExtensionPrincipal,
      handleId: string,
      probeOptions: { signal?: AbortSignal } = {}
    ) => options.probe
      ? options.probe(handleId, probeOptions.signal ?? new AbortController().signal)
      : {
          schemaVersion: 1 as const,
          handleId,
          container: { formatNames: ['mov', 'mp4'], durationMicros: 1_000_000 },
          streams: [{
            index: 0,
            kind: 'video' as const,
            codecName: 'h264',
            width: 320,
            height: 180,
            durationMicros: 1_000_000,
            disposition: { default: true, forced: false, attachedPicture: false }
          }]
        })
  }
  const store = new ExtensionJobStore({ path: join(root, 'jobs.json') })
  const jobs = new ExtensionJobService({ store, progressIntervalMs: 0 })
  const adapter = new ExtensionMediaJobService({
    jobs,
    ffmpeg,
    media: media as never,
    artifacts
  })
  return {
    workspace,
    workspaceId: extensionWorkspaceKey(workspace),
    exportsDirectory,
    targetPath,
    principal,
    handles,
    source,
    output,
    artifacts,
    store,
    jobs,
    adapter
  }
}

async function startTransactionalJob(test: Awaited<ReturnType<typeof transactionalFixture>>) {
  return test.adapter.start(test.principal, {
    arguments: ['-i', '{{input:source}}', '{{output:video}}'],
    inputs: { source: test.source.id },
    outputs: { video: test.output.id }
  })
}

async function expectTransactionalRollback(
  test: Awaited<ReturnType<typeof transactionalFixture>>
): Promise<void> {
  expect(await readFile(test.targetPath, 'utf8')).toBe('sentinel-original')
  expect(await readdir(test.exportsDirectory)).toEqual(['final.mp4'])
  expect(await test.artifacts.listOwned(test.principal, test.workspaceId)).toEqual([])
  expect((await test.handles.list(test.principal)).filter(({ source }) => source === 'generated'))
    .toEqual([])
  await expect(test.handles.reserveOutput(test.principal, test.output.id, 'next-job'))
    .resolves.toBeDefined()
  await test.handles.releaseOutputReservation(test.principal, test.output.id, 'next-job')
}

describe('ExtensionMediaJobService', () => {
  it('fails before publication when generated output does not match its MIME contract', async () => {
      const invalidCases: Array<{
        name: string
        mimeType: string
        byteSize?: number
        probe: MediaProbeResult
      }> = [{
        name: 'video without a video stream',
        mimeType: 'video/mp4',
        probe: {
          schemaVersion: 1,
          handleId: 'media_123456789012',
          container: { formatNames: ['mov', 'mp4'], durationMicros: 1_000_000 },
          streams: [{
            index: 0,
            kind: 'audio',
            disposition: { default: true, forced: false, attachedPicture: false }
          }]
        }
      }, {
        name: 'audio without positive duration',
        mimeType: 'audio/aac',
        probe: {
          schemaVersion: 1,
          handleId: 'media_123456789012',
          container: { formatNames: ['aac'], durationMicros: 0 },
          streams: [{
            index: 0,
            kind: 'audio',
            durationMicros: 0,
            disposition: { default: true, forced: false, attachedPicture: false }
          }]
        }
      }, {
        name: 'image without bounded dimensions',
        mimeType: 'image/png',
        probe: {
          schemaVersion: 1,
          handleId: 'media_123456789012',
          container: { formatNames: ['png_pipe'] },
          streams: [{
            index: 0,
            kind: 'video',
            width: 1920,
            disposition: { default: true, forced: false, attachedPicture: false }
          }]
        }
      }, {
        name: 'subtitle without a subtitle stream',
        mimeType: 'text/vtt',
        probe: {
          schemaVersion: 1,
          handleId: 'media_123456789012',
          container: { formatNames: ['webvtt'] },
          streams: []
        }
      }, {
        name: 'empty subtitle output',
        mimeType: 'application/x-subrip',
        byteSize: 0,
        probe: {
          schemaVersion: 1,
          handleId: 'media_123456789012',
          container: { formatNames: ['srt'] },
          streams: [{
            index: 0,
            kind: 'subtitle',
            disposition: { default: true, forced: false, attachedPicture: false }
          }]
        }
      }]

      for (const invalid of invalidCases) {
        const test = await createMediaJobFixture()
        const generated = {
          ...test.generated,
          displayName: `invalid-${invalid.name}`,
          mimeType: invalid.mimeType,
          ...(invalid.byteSize !== undefined ? { byteSize: invalid.byteSize } : {})
        }
        test.generatedMedia.set(generated.id, generated)
        test.ffmpeg.executeTransaction.mockResolvedValueOnce(test.transactionFor([generated]))
        test.media.probe.mockResolvedValueOnce(invalid.probe)
        const reference = await test.adapter.start(test.principal, {
          arguments: ['-i', '{{input:source}}', '{{output:video}}'],
          inputs: { source: 'media_abcdefghijklmnop' },
          outputs: { video: 'media_qrstuvwxyz12345' }
        })
        await test.jobs.waitForIdle(reference.jobId)
        expect(await test.store.get(reference.jobId), invalid.name).toMatchObject({
          state: 'failed',
          error: { code: 'INVALID_OUTPUT' }
        })
        expect(test.artifacts.createMany, invalid.name).not.toHaveBeenCalled()
      }
    })

  it('does not complete the job when atomic artifact publication fails', async () => {
      const test = await createMediaJobFixture()
      test.artifacts.createMany.mockRejectedValueOnce(
        Object.assign(new Error('Generated artifact limit reached'), { code: 'artifact_limit' })
      )
      const reference = await test.adapter.start(test.principal, {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_abcdefghijklmnop' },
        outputs: { video: 'media_qrstuvwxyz12345' }
      })
      await test.jobs.waitForIdle(reference.jobId)
      expect(await test.store.get(reference.jobId)).toMatchObject({
        state: 'failed',
        error: { code: 'ARTIFACT_LIMIT' }
      })
      expect(test.artifacts.createMany).toHaveBeenCalledTimes(1)
    })

  it('discards artifacts published after cancellation wins the terminal fence', async () => {
      const test = await createMediaJobFixture()
      const publicationStarted = deferred<void>()
      const finishPublication = deferred<void>()
      test.artifacts.createMany.mockImplementationOnce(async (_principal, inputs) => {
        publicationStarted.resolve()
        await finishPublication.promise
        const created = test.buildArtifacts(inputs)
        for (const artifact of created) test.durableArtifacts.set(artifact.artifactId, artifact)
        return created
      })
      const reference = await test.adapter.start(test.principal, {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_abcdefghijklmnop' },
        outputs: { video: 'media_qrstuvwxyz12345' }
      })
      await publicationStarted.promise

      const cancellation = test.jobs.cancel({
        extensionId: test.principal.extensionId,
        workspaceIds: [test.workspaceId]
      }, reference.jobId)
      await expect.poll(async () => Boolean(
        (await test.store.get(reference.jobId))?.cancelRequestedAt
      )).toBe(true)
      finishPublication.resolve()

      await expect(cancellation).resolves.toMatchObject({
        accepted: true,
        snapshot: { state: 'cancelled' }
      })
      expect(test.durableArtifacts.size).toBe(0)
      expect(test.artifacts.discardUncommittedJobArtifacts).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceRoots: [test.workspace] }),
        reference.jobId,
        [expect.objectContaining({
          provenance: expect.objectContaining({ jobId: reference.jobId })
        })]
      )
    })

  it('marks cancellation interrupted when late artifact discard fails', async () => {
      const test = await createMediaJobFixture()
      const publicationStarted = deferred<void>()
      const finishPublication = deferred<void>()
      test.artifacts.createMany.mockImplementationOnce(async (_principal, inputs) => {
        publicationStarted.resolve()
        await finishPublication.promise
        const created = test.buildArtifacts(inputs)
        for (const artifact of created) test.durableArtifacts.set(artifact.artifactId, artifact)
        return created
      })
      test.artifacts.discardUncommittedJobArtifacts.mockRejectedValueOnce(
        new Error('artifact registry write failed')
      )
      const reference = await test.adapter.start(test.principal, {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_abcdefghijklmnop' },
        outputs: { video: 'media_qrstuvwxyz12345' }
      })
      await publicationStarted.promise

      const cancellation = test.jobs.cancel({
        extensionId: test.principal.extensionId,
        workspaceIds: [test.workspaceId]
      }, reference.jobId)
      await expect.poll(async () => Boolean(
        (await test.store.get(reference.jobId))?.cancelRequestedAt
      )).toBe(true)
      finishPublication.resolve()

      await expect(cancellation).resolves.toMatchObject({
        snapshot: {
          state: 'interrupted',
          error: { code: 'CANCELLATION_CLEANUP_INCOMPLETE' }
        }
      })
      expect(test.durableArtifacts.size).toBe(1)
    })

  it('keeps published artifacts when completion wins before cancellation', async () => {
      const test = await createMediaJobFixture()
      const publicationStarted = deferred<void>()
      const finishPublication = deferred<void>()
      test.artifacts.createMany.mockImplementationOnce(async (_principal, inputs) => {
        publicationStarted.resolve()
        await finishPublication.promise
        const created = test.buildArtifacts(inputs)
        for (const artifact of created) test.durableArtifacts.set(artifact.artifactId, artifact)
        return created
      })
      const reference = await test.adapter.start(test.principal, {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_abcdefghijklmnop' },
        outputs: { video: 'media_qrstuvwxyz12345' }
      })
      await publicationStarted.promise
      finishPublication.resolve()
      await test.jobs.waitForIdle(reference.jobId)

      await expect(test.jobs.cancel({
        extensionId: test.principal.extensionId,
        workspaceIds: [test.workspaceId]
      }, reference.jobId)).resolves.toMatchObject({
        accepted: false,
        snapshot: { state: 'completed' }
      })
      expect(test.durableArtifacts.size).toBe(1)
      expect(test.artifacts.discardUncommittedJobArtifacts).not.toHaveBeenCalled()
    })

  it('checks permissions and active workspace before creating a durable record', async () => {
      const test = await createMediaJobFixture()
      const request = {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_abcdefghijklmnop' },
        outputs: { video: 'media_qrstuvwxyz12345' }
      }
      await expect(test.adapter.start({ ...test.principal, permissions: [] }, request))
        .rejects.toMatchObject({ code: 'permission_denied' })
      await expect(test.adapter.start({ ...test.principal, workspaceRoots: [] }, request))
        .rejects.toMatchObject({ code: 'workspace_denied' })
      expect(await test.store.list()).toHaveLength(0)
    })

  it('restores an existing target when post-probe semantic validation fails', async () => {
      const test = await transactionalFixture({
        probe: async (handleId) => ({
          schemaVersion: 1,
          handleId,
          container: { formatNames: ['mov', 'mp4'], durationMicros: 1_000_000 },
          streams: []
        })
      })
      const reference = await startTransactionalJob(test)
      await test.jobs.waitForIdle(reference.jobId)

      expect(await test.store.get(reference.jobId)).toMatchObject({
        state: 'failed',
        error: { code: 'INVALID_OUTPUT' }
      })
      await expectTransactionalRollback(test)
    })

  it('restores an existing target when artifact publication fails', async () => {
      const test = await transactionalFixture()
      vi.spyOn(test.artifacts, 'createMany').mockRejectedValueOnce(
        Object.assign(new Error('Generated artifact limit reached'), { code: 'artifact_limit' })
      )
      const reference = await startTransactionalJob(test)
      await test.jobs.waitForIdle(reference.jobId)

      expect(await test.store.get(reference.jobId)).toMatchObject({
        state: 'failed',
        error: { code: 'ARTIFACT_LIMIT' }
      })
      await expectTransactionalRollback(test)
    })

  it('restores an existing target when cancellation wins after promotion', async () => {
      const probeStarted = deferred<void>()
      const test = await transactionalFixture({
        probe: async (_handleId, signal) => {
          probeStarted.resolve()
          return await new Promise<MediaProbeResult>((_resolve, reject) => {
            const abort = () => reject(Object.assign(new Error('cancelled'), { code: 'process_cancelled' }))
            if (signal.aborted) abort()
            else signal.addEventListener('abort', abort, { once: true })
          })
        }
      })
      const reference = await startTransactionalJob(test)
      await probeStarted.promise
      expect(await readFile(test.targetPath, 'utf8')).toBe('replacement-video')

      await expect(test.jobs.cancel({
        extensionId: test.principal.extensionId,
        workspaceIds: [test.workspaceId]
      }, reference.jobId)).resolves.toMatchObject({
        accepted: true,
        snapshot: { state: 'cancelled' }
      })
      await expectTransactionalRollback(test)
    })

  it('accepts duration-less SRT and atomically publishes safe render provenance', async () => {
      const test = await createMediaJobFixture()
      const subtitle = {
        ...test.generated,
        id: 'media_subtitle_123456',
        displayName: 'captions.srt',
        mimeType: 'application/x-subrip',
        byteSize: 42,
        completionIdentity: 'identity_subtitle_123456'
      }
      test.generatedMedia.set(subtitle.id, subtitle)
      test.ffmpeg.executeTransaction.mockResolvedValueOnce(
        test.transactionFor([test.generated, subtitle])
      )
      test.media.probe
        .mockResolvedValueOnce({
          schemaVersion: 1,
          handleId: test.generated.id,
          container: { formatNames: ['mov', 'mp4'], durationMicros: 1_500_000 },
          streams: [{
            index: 0,
            kind: 'video',
            codecName: 'h264',
            width: 1920,
            height: 1080,
            disposition: { default: true, forced: false, attachedPicture: false }
          }]
        })
        .mockResolvedValueOnce({
          schemaVersion: 1,
          handleId: subtitle.id,
          container: { formatNames: ['srt'] },
          streams: [{
            index: 0,
            kind: 'subtitle',
            codecName: 'subrip',
            disposition: { default: true, forced: false, attachedPicture: false }
          }]
        })
      const reference = await test.adapter.start(test.principal, {
        arguments: ['-i', '{{input:source}}', '{{output:video}}'],
        inputs: { source: 'media_abcdefghijklmnop' },
        outputs: { video: 'media_qrstuvwxyz12345' },
        textOutputs: {
          captions: {
            handleId: subtitle.id,
            mimeType: 'application/x-subrip',
            content: '1\n00:00:00,000 --> 00:00:01,000\nHello\n'
          }
        },
        metadata: {
          projectId: 'project-1',
          pinnedRevision: 7,
          sequenceId: 'sequence-main',
          renderIrDigest: 'd'.repeat(64),
          backendCapabilitiesDigest: 'e'.repeat(64),
          renderRange: { startFrame: 12, endFrame: 48 },
          playbackMode: 'composed-proof',
          renderKind: 'h264-mp4',
          canvasPreset: '9:16',
          proofFrame: 42,
          captionMode: 'both',
          subtitleFormat: 'srt',
          derivedId: 'derived-preview-1',
          assetId: 'asset-interview-1',
          dedupeKey: 'b'.repeat(64),
          derivedKind: 'preview',
          sourceFingerprint: 'c'.repeat(64),
          producerId: 'kun-video-editor.preview',
          producerVersion: '1.1.0',
          priority: 'interactive',
          derivedPhase: 'final',
          derivedPhaseIndex: 0,
          derivedPhaseCount: 1,
          sourcePath: '/must/not/leak',
          invalidRevision: -1
        }
      })
      await test.jobs.waitForIdle(reference.jobId)
      expect(await test.store.get(reference.jobId)).toMatchObject({
        state: 'completed',
        result: {
          generatedArtifacts: [
            { mediaKind: 'video', durationMicros: 1_500_000 },
            { mediaKind: 'subtitle', mimeType: 'application/x-subrip' }
          ]
        }
      })
      const expectedMetadata = {
        projectId: 'project-1',
        pinnedRevision: 7,
        sequenceId: 'sequence-main',
        renderIrDigest: 'd'.repeat(64),
        backendCapabilitiesDigest: 'e'.repeat(64),
        renderRange: { startFrame: 12, endFrame: 48 },
        playbackMode: 'composed-proof',
        renderKind: 'h264-mp4',
        canvasPreset: '9:16',
        proofFrame: 42,
        captionMode: 'both',
        subtitleFormat: 'srt',
        derivedId: 'derived-preview-1',
        assetId: 'asset-interview-1',
        dedupeKey: 'b'.repeat(64),
        derivedKind: 'preview',
        sourceFingerprint: 'c'.repeat(64),
        producerId: 'kun-video-editor.preview',
        producerVersion: '1.1.0',
        priority: 'interactive',
        derivedPhase: 'final',
        derivedPhaseIndex: 0,
        derivedPhaseCount: 1
      }
      expect(test.artifacts.createMany).toHaveBeenCalledWith(
        expect.any(Object),
        [
          expect.objectContaining({ provenance: { jobId: reference.jobId, operation: 'media.startFfmpegJob', metadata: expectedMetadata } }),
          expect.objectContaining({ provenance: { jobId: reference.jobId, operation: 'media.startFfmpegJob', metadata: expectedMetadata } })
        ]
      )
      const inputs = test.artifacts.createMany.mock.calls[0]?.[1]
      expect(inputs?.[1]).not.toHaveProperty('durationMicros')
    })

  it('publishes a text-only subtitle job as one durable generated artifact', async () => {
      const test = await createMediaJobFixture()
      const subtitle = {
        ...test.generated,
        id: 'media_subtitle_only_1234',
        displayName: 'captions.vtt',
        mimeType: 'text/vtt',
        byteSize: 52,
        completionIdentity: 'identity_subtitle_only_1234'
      }
      test.generatedMedia.set(subtitle.id, subtitle)
      test.ffmpeg.executeTransaction.mockResolvedValueOnce(test.transactionFor([subtitle]))
      test.media.probe.mockResolvedValueOnce({
        schemaVersion: 1,
        handleId: subtitle.id,
        container: { formatNames: ['webvtt'] },
        streams: [{
          index: 0,
          kind: 'subtitle',
          codecName: 'webvtt',
          disposition: { default: true, forced: false, attachedPicture: false }
        }]
      })
      const request = {
        arguments: [],
        inputs: {},
        outputs: {},
        textOutputs: {
          captions: {
            handleId: 'media_subtitle_target_01',
            mimeType: 'text/vtt' as const,
            content: 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n'
          }
        },
        metadata: {
          projectId: 'project-1',
          pinnedRevision: 8,
          renderKind: 'subtitles',
          captionMode: 'sidecar',
          subtitleFormat: 'vtt'
        }
      }

      const reference = await test.adapter.start(test.principal, request)
      await test.jobs.waitForIdle(reference.jobId)
      expect(test.ffmpeg.executeTransaction).toHaveBeenCalledWith(
        expect.any(Object),
        request,
        expect.objectContaining({ operationId: reference.jobId })
      )
      expect(await test.store.get(reference.jobId)).toMatchObject({
        kind: 'media.ffmpeg',
        state: 'completed',
        result: {
          data: {
            outputs: [{
              mediaHandleId: subtitle.id,
              displayName: 'captions.vtt',
              mimeType: 'text/vtt'
            }]
          },
          generatedArtifacts: [{
            mediaKind: 'subtitle',
            mimeType: 'text/vtt'
          }]
        }
      })
      expect(test.artifacts.createMany).toHaveBeenCalledWith(
        expect.any(Object),
        [expect.objectContaining({
          provenance: {
            jobId: reference.jobId,
            operation: 'media.startFfmpegJob',
            metadata: request.metadata
          }
        })]
      )
    })

  it('publishes a schema-validated OTIO document without probing it as media', async () => {
      const test = await createMediaJobFixture()
      const content = JSON.stringify({
        OTIO_SCHEMA: 'SerializableCollection.1',
        name: 'Revision 8',
        children: [],
        metadata: { kun: { projectId: 'project-1', projectRevision: 8 } }
      })
      const interchange = {
        ...test.generated,
        id: 'media_otio_document_0001',
        displayName: 'revision-8.otio',
        mimeType: 'application/x-otio+json',
        byteSize: Buffer.byteLength(content, 'utf8'),
        completionIdentity: 'identity_otio_document_0001'
      }
      test.generatedMedia.set(interchange.id, interchange)
      test.ffmpeg.executeTransaction.mockResolvedValueOnce(test.transactionFor([interchange]))
      const request = {
        arguments: [],
        inputs: {},
        outputs: {},
        textOutputs: {
          interchange: {
            handleId: 'media_otio_target_00001',
            mimeType: 'application/x-otio+json' as const,
            content
          }
        },
        metadata: {
          projectId: 'project-1',
          sequenceId: 'sequence-main',
          pinnedRevision: 8,
          interchangeAdapterId: 'kun.otio-json',
          interchangeAdapterVersion: '1.0.0',
          documentDigest: 'a'.repeat(64),
          projectDigest: 'b'.repeat(64),
          lossCount: 3,
          portableLossless: false,
          kunRoundTripLossless: true,
          sourcePath: '/must/not/leak'
        }
      }

      const reference = await test.adapter.start(test.principal, request)
      await test.jobs.waitForIdle(reference.jobId)

      expect(test.media.probe).not.toHaveBeenCalled()
      expect(await test.store.get(reference.jobId)).toMatchObject({
        state: 'completed',
        result: {
          generatedArtifacts: [{
            mediaKind: 'document',
            mimeType: 'application/x-otio+json',
            provenance: {
              metadata: {
                projectId: 'project-1',
                sequenceId: 'sequence-main',
                pinnedRevision: 8,
                interchangeAdapterId: 'kun.otio-json',
                documentDigest: 'a'.repeat(64),
                projectDigest: 'b'.repeat(64),
                lossCount: 3,
                portableLossless: false,
                kunRoundTripLossless: true
              }
            }
          }]
        }
      })
      expect(JSON.stringify(test.artifacts.createMany.mock.calls)).not.toContain('/must/not/leak')
    })
})
