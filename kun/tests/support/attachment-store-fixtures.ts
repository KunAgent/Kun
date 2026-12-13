import { type ModelCapabilityMetadata } from '../../src/contracts/capabilities.js'
import type { LocalTool } from '../../src/adapters/tool/local-tool-host.js'

export function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(24)
  buffer[0] = 0x89
  buffer[1] = 0x50
  buffer[2] = 0x4e
  buffer[3] = 0x47
  buffer[4] = 0x0d
  buffer[5] = 0x0a
  buffer[6] = 0x1a
  buffer[7] = 0x0a
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

export function visionCapabilities(): ModelCapabilityMetadata {
  return {
    id: 'vision-model',
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    supportsToolCalling: true,
    contextWindowTokens: 128_000,
    messageParts: ['text', 'image_url']
  }
}

export function generateImageTool(): LocalTool {
  return {
    name: 'generate_image',
    description: 'Generate or edit an image.',
    inputSchema: {
      type: 'object',
      properties: { reference_attachment_ids: {}, reference_image_paths: {} }
    },
    toolKind: 'tool_call',
    policy: 'auto',
    async execute() {
      return { output: { ok: true } }
    }
  }
}
