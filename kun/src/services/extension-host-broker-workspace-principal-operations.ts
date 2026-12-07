import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { WorkspaceFileSchema, type ProviderBinding } from '@kun/extension-api'
import type { JsonValue } from '../extensions/types.js'
import type { ExtensionPrincipal } from './extension-agent-service.js'
import { type ExtensionHostBroker, expandProviderPermissions, confinedWorkspacePath } from './extension-host-broker-core.js'

export const extensionHostBrokerWorkspacePrincipalOperations = {
async workspace(this: ExtensionHostBroker, principal: ExtensionPrincipal, method: string, params: JsonValue) {
    if (method === 'workspace.writeFile') {
      const input = WorkspaceFileSchema.parse(params)
      const target = await confinedWorkspacePath(principal, input.path, true)
      const content = input.encoding === 'base64' ? Buffer.from(input.content, 'base64') : Buffer.from(input.content)
      if (content.byteLength > 8 * 1024 * 1024) throw new Error('workspace write exceeds 8 MiB')
      await writeFile(target, content)
      return null
    }
    const input = z.strictObject({
      path: z.string().min(1).max(4096),
      encoding: z.enum(['utf8', 'base64']).optional()
    }).parse(params)
    const target = await confinedWorkspacePath(principal, input.path, false)
    if (method === 'workspace.readFile') {
      const content = await readFile(target)
      if (content.byteLength > 8 * 1024 * 1024) throw new Error('workspace read exceeds 8 MiB')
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
