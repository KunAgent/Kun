import { z } from 'zod'
import { AttachmentsCapabilityConfig } from '../contracts/capabilities.js'
import { AttachmentUploadRequest } from '../contracts/attachments.js'
import { readJsonBody } from '../server/read-json-body.js'
import { jsonResponse } from '../server/response.js'
import type { Router } from '../server/router.js'
import {
  decodeBinaryAttachmentBuffer,
  encodeBinaryAttachmentFrame
} from './in-process-manager-transport.js'
import { authorizedAsync, validation } from './service-manager-router-auth.js'
import { MAX_MANAGER_DATA_BODY_BYTES } from './service-manager-state.js'
import type { ManagerSharedDataStore } from './shared-data-store.js'
import { attachmentScopeRequest } from './shared-data-store-contracts.js'

export const ATTACHMENT_BINARY_CAPABILITY = 'attachment-binary-v1'
const AttachmentBinaryCreateMetaSchema = z.object({
  config: AttachmentsCapabilityConfig,
  metadata: AttachmentUploadRequest.omit({ dataBase64: true })
}).strict()

async function readBinaryBody(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; buffer: Buffer } | { ok: false; response: ReturnType<typeof jsonResponse> }> {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (contentType !== 'application/octet-stream') {
    return {
      ok: false,
      response: jsonResponse({ code: 'validation_error', message: 'unsupported Content-Type: expected application/octet-stream' }, 415)
    }
  }
  const declaredLength = Number(request.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await request.body?.cancel().catch(() => undefined)
    return {
      ok: false,
      response: jsonResponse({ code: 'validation_error', message: `binary body exceeds ${maxBytes} byte limit` }, 413)
    }
  }
  if (!request.body) return { ok: false, response: validation('missing binary attachment frame') }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return {
          ok: false,
          response: jsonResponse({ code: 'validation_error', message: `binary body exceeds ${maxBytes} byte limit` }, 413)
        }
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return { ok: true, buffer: Buffer.concat(chunks, totalBytes) }
}

/**
 * Length-prefixed binary attachment endpoints for cross-process callers so
 * attachment bytes skip base64 expansion and UTF-8 JSON parsing.
 */
export function addManagerBinaryAttachmentRoutes(
  router: Router,
  managerToken: string,
  store: ManagerSharedDataStore
): void {
  router.add('POST', '/v1/data/attachment-binary/create', (request) => authorizedAsync(
    request,
    managerToken,
    async () => {
      const raw = await readBinaryBody(request, MAX_MANAGER_DATA_BODY_BYTES)
      if (!raw.ok) return raw.response
      let frame: { meta: unknown; data: Buffer }
      try {
        frame = decodeBinaryAttachmentBuffer(raw.buffer)
      } catch (error) {
        return validation(error instanceof Error ? error.message : 'invalid binary attachment frame')
      }
      try {
        const parsed = AttachmentBinaryCreateMetaSchema.parse(frame.meta)
        const result = await store.createAttachmentBinary({
          config: parsed.config,
          metadata: parsed.metadata,
          data: frame.data
        })
        return jsonResponse({ result })
      } catch (error) {
        if (error instanceof z.ZodError) return validation('invalid attachment-store request', error.issues)
        throw error
      }
    }
  ))
  router.add('POST', '/v1/data/attachment-binary/resolve-content', (request) => authorizedAsync(
    request,
    managerToken,
    async () => {
      const body = await readJsonBody(request)
      if (!body.ok) return body.response
      try {
        const envelope = z.object({
          config: AttachmentsCapabilityConfig,
          value: z.unknown()
        }).strict().parse(body.value)
        const scoped = attachmentScopeRequest(envelope.value)
        const { data, ...metadata } = await store.resolveAttachmentBinary({
          config: envelope.config,
          id: scoped.id,
          scope: scoped.scope
        })
        const frame = encodeBinaryAttachmentFrame(metadata, data)
        return new Response(new Uint8Array(frame.buffer as ArrayBuffer, frame.byteOffset, frame.byteLength), {
          status: 200,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': String(frame.byteLength)
          }
        })
      } catch (error) {
        if (error instanceof z.ZodError) return validation('invalid attachment-store request', error.issues)
        throw error
      }
    }
  ))
}
