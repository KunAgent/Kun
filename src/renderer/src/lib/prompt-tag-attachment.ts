import {
  ComposerContextAttachmentSchema,
  type ComposerContextAttachment
} from '@kun/extension-api'
import { workspaceRootIdentityKey } from './workspace-path'

export const PROMPT_TAG_KIND = 'prompt-tag'
export const LOCAL_MODEL_PROVIDER_SKILL_ID = 'local-model-provider'
export const DEFAULT_WORKSPACE_SHORTCUT = '~/.kun/default_workspace'
export const LOCAL_PROVIDERS_RELATIVE_DIR = 'local-providers'

export type PromptTagMode = 'create' | 'edit' | 'troubleshoot'

export type PromptTagDraft = {
  skillId: string
  label: string
  summary: string
  instructionsHint?: string
  securityNote?: string
  mode?: PromptTagMode
  targetExtensionId?: string
  targetDirectoryName?: string
  targetDisplayName?: string
  diagnosticError?: string
}

export type PromptTagDisplay = {
  skillId: string
  label: string
  summary: string
  instructionsHint?: string
  securityNote?: string
  mode?: PromptTagMode
  targetExtensionId?: string
  targetDirectoryName?: string
  targetDisplayName?: string
  diagnosticError?: string
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function clipCodePoints(value: string, max: number): string {
  const chars = Array.from(value)
  return chars.length > max ? `${chars.slice(0, Math.max(1, max - 1)).join('')}…` : value
}

/**
 * ComposerContextReferenceSchema rejects values starting like absolute paths
 * (`/…`, `file:…`, `C:\…`). Prefixing free text keeps arbitrary notes valid.
 */
function safeReferenceString(raw: string | undefined, max = 400): string | undefined {
  const trimmed = raw?.replace(/\s+/g, ' ').trim() ?? ''
  if (!trimmed) return undefined
  const clipped = clipCodePoints(trimmed, max)
  return /^(?:file:|\/|\\\\|[A-Za-z]:[\\/])/i.test(clipped) ? `· ${clipped}` : clipped
}

function stripSafePrefix(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = value.replace(/^· /, '').trim()
  return cleaned || undefined
}

function sanitizeRelativeSubdir(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') ?? ''
  if (!trimmed) return undefined
  const segments = trimmed.split('/').filter((segment) => segment && segment !== '.' && segment !== '..')
  if (segments.length === 0) return undefined
  return safeReferenceString(segments.join('/'), 200)
}

export async function createPromptTagAttachment(input: {
  workspaceRoot: string
  threadId?: string | null
  draft: PromptTagDraft
  now?: number
}): Promise<ComposerContextAttachment> {
  const { draft } = input
  const skillId = draft.skillId.trim().replace(/^[/$@]+/, '')
  const workspaceId = await sha256Hex(input.workspaceRoot.trim() || '__default__')
  const identity = await sha256Hex(JSON.stringify({
    workspaceId,
    threadId: input.threadId ?? '',
    kind: PROMPT_TAG_KIND,
    skillId
  }))
  const label = clipCodePoints(draft.label.replace(/\s+/g, ' ').trim() || skillId, 120)
  const summary = clipCodePoints(draft.summary.replace(/\s+/g, ' ').trim() || label, 800)
  const instructionsHint = safeReferenceString(draft.instructionsHint, 500)
  const securityNote = safeReferenceString(draft.securityNote, 300)
  const targetExtensionId = safeReferenceString(draft.targetExtensionId, 160)
  const targetDirectoryName = sanitizeRelativeSubdir(draft.targetDirectoryName)
  const targetDisplayName = safeReferenceString(draft.targetDisplayName, 160)
  const diagnosticError = safeReferenceString(draft.diagnosticError, 400)

  return ComposerContextAttachmentSchema.parse({
    schemaVersion: 1,
    id: `prompt-tag-${identity.slice(0, 24)}`,
    title: label,
    summary,
    reference: {
      kind: PROMPT_TAG_KIND,
      schemaVersion: 1,
      skillId: safeReferenceString(skillId, 128) ?? skillId,
      label: safeReferenceString(label, 160) ?? skillId,
      summary: safeReferenceString(summary, 500) ?? label,
      ...(instructionsHint ? { instructionsHint } : {}),
      ...(securityNote ? { securityNote } : {}),
      ...(draft.mode ? { mode: draft.mode } : {}),
      ...(targetExtensionId ? { targetExtensionId } : {}),
      ...(targetDirectoryName ? { targetDirectoryName } : {}),
      ...(targetDisplayName ? { targetDisplayName } : {}),
      ...(diagnosticError ? { diagnosticError } : {})
    },
    revision: Math.max(0, Math.floor(input.now ?? Date.now())),
    generation: 0,
    attachmentId: `workspace-selection-context:${identity}`,
    provenance: { source: 'workspace-selection', workspaceId }
  })
}

export function promptTagFromComposerContext(
  attachment: ComposerContextAttachment
): PromptTagDisplay | null {
  const ref = attachment.reference as Record<string, unknown>
  if (ref.kind !== PROMPT_TAG_KIND) return null
  const skillId = stripSafePrefix(ref.skillId)
  if (!skillId) return null
  const label = stripSafePrefix(ref.label) ?? attachment.title
  const summary = stripSafePrefix(ref.summary) ?? attachment.summary
  const instructionsHint = stripSafePrefix(ref.instructionsHint)
  const securityNote = stripSafePrefix(ref.securityNote)
  const mode = ref.mode === 'create' || ref.mode === 'edit' || ref.mode === 'troubleshoot'
    ? ref.mode
    : undefined
  const targetExtensionId = stripSafePrefix(ref.targetExtensionId)
  const targetDirectoryName = stripSafePrefix(ref.targetDirectoryName)
  const targetDisplayName = stripSafePrefix(ref.targetDisplayName)
  const diagnosticError = stripSafePrefix(ref.diagnosticError)
  return {
    skillId,
    label,
    summary,
    ...(instructionsHint ? { instructionsHint } : {}),
    ...(securityNote ? { securityNote } : {}),
    ...(mode ? { mode } : {}),
    ...(targetExtensionId ? { targetExtensionId } : {}),
    ...(targetDirectoryName ? { targetDirectoryName } : {}),
    ...(targetDisplayName ? { targetDisplayName } : {}),
    ...(diagnosticError ? { diagnosticError } : {})
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function applyPromptTagSkillPrefix(
  trimmedText: string,
  displayText: string | undefined,
  composerContexts: readonly ComposerContextAttachment[]
): { prompt: string; displayText: string | undefined } {
  const tags = composerContexts
    .map((attachment) => promptTagFromComposerContext(attachment))
    .filter((tag): tag is PromptTagDisplay => Boolean(tag))
  if (tags.length === 0) return { prompt: trimmedText, displayText }

  const prefixes: string[] = []
  const lower = trimmedText.toLowerCase()
  for (const tag of tags) {
    const id = tag.skillId.trim()
    if (!id) continue
    const explicitPattern = new RegExp(`(?:^|\\s)(?:/skill:|\\$|@)${escapeRegExp(id.toLowerCase())}(?:\\b|$)`)
    if (!explicitPattern.test(lower) && !prefixes.includes(`/skill:${id}`)) {
      prefixes.push(`/skill:${id}`)
    }
  }
  if (prefixes.length === 0) return { prompt: trimmedText, displayText }
  return {
    prompt: `${prefixes.join(' ')} ${trimmedText}`,
    displayText: displayText?.trim() || trimmedText
  }
}

export function resolveKnownDefaultWorkspaceRoot(state: {
  workspaceRoot: string
  codeWorkspaceRoots: readonly string[]
}): string {
  const candidates = [state.workspaceRoot, ...state.codeWorkspaceRoots]
  for (const candidate of candidates) {
    const trimmed = candidate.trim()
    if (trimmed && workspaceRootIdentityKey(trimmed) === DEFAULT_WORKSPACE_SHORTCUT) {
      return trimmed
    }
  }
  return DEFAULT_WORKSPACE_SHORTCUT
}
