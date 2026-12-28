import { z } from 'zod'

export const ACP_REGISTRY_INDEX = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
export const RegistryId = z.string().regex(/^[a-z][a-z0-9-]{0,38}$/)
export const RegistryVersion = z.string().regex(/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/)
export const RegistryDigest = z.string().regex(/^[a-f0-9]{64}$/)
const kind = z.enum(['binary', 'npx', 'uvx'])
export const RegistrySelection = z.object({
  id: RegistryId, version: RegistryVersion, kind, fingerprint: RegistryDigest, confirm: z.literal(true)
}).strict()
export type RegistrySelection = z.infer<typeof RegistrySelection>

/** Provenance alongside the user provider; never interpreted as a launch instruction. */
export const RegistryReceipt = z.object({
  id: RegistryId, version: RegistryVersion, kind, source: z.string().min(1).max(1024),
  sha256: RegistryDigest.optional(), command: z.string().min(1).max(4096),
  args: z.array(z.string().max(1024)).max(32)
}).strict()
export type RegistryReceipt = z.infer<typeof RegistryReceipt>
export type RegistryOption = {
  kind: RegistryReceipt['kind']
  source: string
  command: string
  args: string[]
  sha256?: string
  unsupported?: 'platform' | 'digest' | 'source' | 'format' | 'launch' | 'pin'
}
export type RegistryAgent = {
  id: string
  name: string
  description: string
  version: string
  repository?: string
  licenseUrl?: string
  targets: string[]
  options: RegistryOption[]
  fingerprint: string
}
export type RegistryIndex = { platform: string; agents: RegistryAgent[] }
