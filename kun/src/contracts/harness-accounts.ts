import { z } from 'zod'
import { ModelConnectionCredentialStatusSchema } from './model-connections.js'

export const HARNESS_ACCOUNT_SOURCES = {
  'claude-code': { kind: 'agent-sdk', presetSource: 'claude-subscription' },
  cursor: { kind: 'cursor-sdk', presetSource: 'cursor-subscription' }
} as const

export type ManagedHarnessAccountId = keyof typeof HARNESS_ACCOUNT_SOURCES

export function managedHarnessAccountId(id: string): ManagedHarnessAccountId | undefined {
  return id === 'claude-code' || id === 'cursor' ? id : undefined
}

export function harnessAccountKind(id: string, mode: string) {
  if (id === 'claude-code' && mode === 'native-login') return HARNESS_ACCOUNT_SOURCES[id].kind
  if (id === 'cursor' && mode === 'provider') return HARNESS_ACCOUNT_SOURCES[id].kind
  return undefined
}

export function managedAccountForRoute(id?: string, mode?: string): ManagedHarnessAccountId | undefined {
  const owner = managedHarnessAccountId(id ?? '')
  return owner && (!mode || harnessAccountKind(owner, mode)) ? owner : undefined
}

export function usesSystemLogin(id: string, mode: string, source?: string): boolean {
  return mode === 'native-login' && !(harnessAccountKind(id, mode) && source && source !== 'default')
}

export function namedClaudeAccountId(id?: string, mode?: string, source?: string): string | undefined {
  return id === 'claude-code' && mode === 'native-login' && source && source !== 'default' ? source : undefined
}

export function harnessOwnsAccountKind(kind: string | undefined): boolean {
  return kind === HARNESS_ACCOUNT_SOURCES['claude-code'].kind || kind === HARNESS_ACCOUNT_SOURCES.cursor.kind
}

const revision = z.number().int().nonnegative()
const name = z.string().trim().min(1).max(120)
const credential = z.string().trim().min(1).max(64 * 1024)

export const CreateHarnessAccountSchema = z.object({ expectedRevision: revision, name, credential }).strict()
export const EditHarnessAccountSchema = z.union([
  z.object({ expectedRevision: revision, name }).strict(),
  z.object({ expectedRevision: revision, credential }).strict()
])
export const HarnessAccountSchema = z.object({
  id: z.string(),
  /** Opaque credential owner, distinct from the editable SDK profile slot. */
  accountId: z.string().min(1).max(128).optional(),
  name,
  enabled: z.boolean().optional(),
  credentialStatus: ModelConnectionCredentialStatusSchema,
  models: z.array(z.string()),
  modelInfo: z.array(z.object({
    id: z.string(), displayName: z.string().optional(), isDefault: z.boolean().optional(),
    reasoningEfforts: z.array(z.string()).optional()
  })).optional()
}).strict()

export const HarnessAccountsSchema = z.object({
  revision,
  accounts: z.array(HarnessAccountSchema),
  createdId: z.string().optional()
}).strict()

export type HarnessAccounts = z.infer<typeof HarnessAccountsSchema>
export type HarnessAccount = z.infer<typeof HarnessAccountSchema>
export type CreateHarnessAccount = z.infer<typeof CreateHarnessAccountSchema>
export type EditHarnessAccount = z.infer<typeof EditHarnessAccountSchema>
