import { constants } from 'node:fs'
import { open, readdir, stat, type FileHandle } from 'node:fs/promises'
import { z } from 'zod'
import { WorkspaceFileSchema, type ProviderBinding } from '@kun/extension-api'
import type { JsonValue } from '../extensions/types.js'
import type { ExtensionPrincipal } from './extension-agent-service.js'
import { type ExtensionHostBroker, expandProviderPermissions, confinedWorkspacePath } from './extension-host-broker-core.js'

const MAX_WORKSPACE_FILE_BYTES = 8 * 1024 * 1024
const WORKSPACE_READ_CHUNK_BYTES = 64 * 1024

async function readBoundedFileHandle(handle: FileHandle, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  while (true) {
    const toRead = Math.min(WORKSPACE_READ_CHUNK_BYTES, maxBytes - total + 1)
    const buffer = Buffer.allocUnsafe(toRead)
    const { bytesRead } = await handle.read(buffer, 0, toRead, null)
    if (bytesRead === 0) break
    total += bytesRead
    if (total > maxBytes) throw new Error('workspace read exceeds 8 MiB')
    chunks.push(bytesRead === buffer.byteLength ? buffer : buffer.subarray(0, bytesRead))
  }
  return Buffer.concat(chunks, total)
}

export const extensionHostBrokerWorkspacePrincipalOperations = {
async workspace(this: ExtensionHostBroker, principal: ExtensionPrincipal, method: string, params: JsonValue) {
    if (method === 'workspace.writeFile') {
      const input = WorkspaceFileSchema.parse(params)
      const target = await confinedWorkspacePath(principal, input.path, true)
      const content = input.encoding === 'base64' ? Buffer.from(input.content, 'base64') : Buffer.from(input.content)
      if (content.byteLength > MAX_WORKSPACE_FILE_BYTES) throw new Error('workspace write exceeds 8 MiB')
      const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0)
      const handle = await open(target, flags, 0o600)
      try {
        await handle.writeFile(content)
      } finally {
        await handle.close()
      }
      return null
    }
    const input = z.strictObject({
      path: z.string().min(1).max(4096),
      encoding: z.enum(['utf8', 'base64']).optional()
    }).parse(params)
    const target = await confinedWorkspacePath(principal, input.path, false)
    if (method === 'workspace.readFile') {
      const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      let content: Buffer
      try {
        const info = await handle.stat()
        if (!info.isFile()) throw new Error('workspace path is not a regular file')
        if (info.size > MAX_WORKSPACE_FILE_BYTES) throw new Error('workspace read exceeds 8 MiB')
        content = await readBoundedFileHandle(handle, MAX_WORKSPACE_FILE_BYTES)
      } finally {
        await handle.close()
      }
      return {
        path: input.path,
        content: (input.encoding ?? 'utf8') === 'base64' ? content.toString('base64') : content.toString('utf8'),
        encoding: input.encoding ?? 'utf8'
      }
    }
    if (method === 'workspace.stat') {
      const info = await stat(target)
      return {
        path: input.path,
        type: info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other',
        size: info.size,
        modifiedAt: info.mtime.toISOString()
      }
    }
    const entries = await readdir(target, { withFileTypes: true })
    return entries.slice(0, 10_000).map((entry) => ({
      name: entry.name,
      type: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other'
    }))
  },

async expandPrincipalForBinding(this: ExtensionHostBroker,
    principal: ExtensionPrincipal,
    binding?: ProviderBinding
  ): Promise<ExtensionPrincipal> {
    if (!binding) return principal
    return this['expandPrincipalForProviderId'](principal, binding.providerId)
  },

async ensureProfiles(this: ExtensionHostBroker, principal: ExtensionPrincipal, force = false): Promise<void> {
    const manifest = await this['options'].resolveManifest?.(principal.extensionId)
    if (!manifest) return
    const definitions = manifest.contributes.agentProfiles.map((profile) => ({
      id: profile.id,
      displayName: profile.title,
      ...(profile.description ? { description: profile.description } : {}),
      ...(profile.instructions ? { instructionOverlay: profile.instructions } : {}),
      ...(profile.providerBinding ? {
        providerBinding: {
          ...profile.providerBinding,
          providerId: this['resolveProviderId'](principal, profile.providerBinding.providerId)
        }
      } : {}),
      ...(profile.allowedTools ? { allowedToolScopes: profile.allowedTools } : {}),
      ...(profile.budget ? {
        defaultBudget: {
          ...profile.budget,
          ...(profile.budget.maxEvents ? { maxRetainedEvents: profile.budget.maxEvents } : {})
        }
      } : {}),
      visibility: profile.visibility
    }))
    const signature = JSON.stringify(definitions)
    const current = this['profileRegistrations'].get(principal.extensionId)
    if (!force && current?.signature === signature) return
    current?.dispose()
    const dispose = this['options'].profiles.register({
      extensionId: principal.extensionId,
      extensionVersion: principal.extensionVersion,
      profiles: definitions
    })
    this['profileRegistrations'].set(principal.extensionId, { signature, dispose })
  },

expandPrincipalForProviderId(this: ExtensionHostBroker, principal: ExtensionPrincipal, providerId: string): ExtensionPrincipal {
    const registration = [...this['providers'].values()].find((entry) =>
      entry.extensionId === principal.extensionId &&
      (entry.providerId === providerId || entry.localId === providerId)
    )
    return registration
      ? expandProviderPermissions(principal, registration.localId, registration.providerId)
      : principal
  },

resolveProviderId(this: ExtensionHostBroker, principal: ExtensionPrincipal, providerId: string): string {
    return [...this['providers'].values()].find((entry) =>
      entry.extensionId === principal.extensionId &&
      (entry.providerId === providerId || entry.localId === providerId)
    )?.providerId ?? providerId
  },

expandPrincipalForAllProviders(this: ExtensionHostBroker, principal: ExtensionPrincipal): ExtensionPrincipal {
    let expanded = principal
    for (const registration of this['providers'].values()) {
      if (registration.extensionId === principal.extensionId) {
        expanded = expandProviderPermissions(expanded, registration.localId, registration.providerId)
      }
    }
    return expanded
  },

principalWithProviderPermissions(this: ExtensionHostBroker,
    extensionId: string,
    permissions: readonly string[],
    providerId: string
  ): ExtensionPrincipal {
    return {
      extensionId,
      extensionVersion: 'unknown',
      permissions: [...permissions],
      workspaceRoots: [],
      workspaceTrusted: false
    }
  },
}
