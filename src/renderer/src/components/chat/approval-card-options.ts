import type { ApprovalChoice, ApprovalPermissionOption } from '@shared/approval-choice'

type Translate = (key: string, options?: Record<string, unknown>) => string

/** Request family the option copy is written for ('edit' phrases scopes as paths). */
export type ApprovalOptionFamily = 'email' | 'command' | 'edit' | 'other'

/** The subject is its own line, never a shortened part of the action. */
export type ApprovalOptionDescription = { text: string } | { code: string; sharedPrefix?: number }

export type ApprovalOptionRow = {
  label: string
  description?: ApprovalOptionDescription
  decision: 'allow' | 'deny'
  choice?: ApprovalChoice
}

type OptionCopy = Pick<ApprovalOptionRow, 'label' | 'description'>

// Only localize complete patterns. A second subject, an exception or a
// different lifetime must not disappear just because the name contains quotes.
const ALWAYS_SCOPE = /^(?:always allow |allow always )?(`[^`]+`|"[^"]+"|“[^”]+”|[A-Z][A-Za-z]*\([^()]+\))$/i
const SESSION_SCOPE = /^allow (edits in )?(`[^`]+`|"[^"]+"|“[^”]+”|[A-Z][A-Za-z]*\([^()]+\)) for this session$/i

/** Keep wildcards, command whitespace and the tool name in e.g. Bash(npm test:*). */
function scopeText(value: string): string {
  return /^[`"“]/.test(value) ? value.slice(1, -1) : value
}

function optionCopy(
  kind: ApprovalPermissionOption['kind'],
  name: string | undefined,
  family: ApprovalOptionFamily,
  t: Translate
): OptionCopy {
  const text = name?.trim() ?? ''
  const simple = text.replace(/[.!。！]+$/, '')
  if (kind === 'allow_always') {
    const session = SESSION_SCOPE.exec(text)
    if (session) {
      return {
        label: session[1] ? t('composerApproval.option.sessionEdit') : t('composerApproval.option.sessionAllow'),
        description: { code: scopeText(session[2]) }
      }
    }
    const scope = ALWAYS_SCOPE.exec(text)
    if (scope) {
      return {
        label: family === 'edit' ? t('composerApproval.option.alwaysEdit') : t('composerApproval.option.allowAlways'),
        description: { code: scopeText(scope[1]) }
      }
    }
  }

  // ACP's *_always kind alone does not specify a session lifetime.
  const labels = {
    allow_once: family === 'email' ? 'approvalEmailSend' : 'composerApproval.option.once',
    reject_once: family === 'email' ? 'approvalEmailDontSend' : 'composerApproval.option.deny',
    allow_always: 'composerApproval.option.allowAlways',
    reject_always: 'composerApproval.option.denyAlways'
  }
  const generic = {
    allow_once: /^(?:yes|ok(?:ay)?|allow|approve|accept|run|once|(?:allow|run) once|allow (?:for )?this (?:time|once))$/i,
    reject_once: /^(?:no|deny|reject|skip|cancel|decline|(?:deny|reject) once)$/i,
    allow_always: /^(?:always|always allow|(?:allow|run) always)$/i,
    reject_always: /^(?:always (?:deny|reject)|(?:deny|reject) always)$/i
  }
  const label = t(labels[kind])
  return !text || generic[kind].test(simple) || text === label ? { label } : { label, description: { text } }
}

// Compare whole directory components, not characters. Keep the common parent
// readable; emphasize the branches, including different parents of equal names.
function emphasizeBranches(rows: ApprovalOptionRow[]): void {
  const scopes = rows.flatMap(({ description }) => description && 'code' in description ? [description] : [])
  if (scopes.length < 2) return
  let parent = scopes[0].code
  for (const { code } of scopes.slice(1)) {
    let index = 0
    while (index < parent.length && parent[index] === code[index]) index++
    parent = parent.slice(0, index)
  }
  const sharedPrefix = Math.max(parent.lastIndexOf('/'), parent.lastIndexOf('\\')) + 1
  if (sharedPrefix) {
    for (const scope of scopes) scope.sharedPrefix = sharedPrefix
  }
}

/*
 * Row order by how much a decision grants: the first row is pre-selected, so
 * Enter or Confirm on an untouched card must never pick a broader scope than
 * "allow once", whatever order the runtime listed its options in.
 */
const OPTION_RANK: Record<ApprovalPermissionOption['kind'], number> = {
  allow_once: 0,
  allow_always: 1,
  reject_always: 2,
  reject_once: 3
}

/**
 * Numbered decision rows: allow once, then the runtime's broader scopes
 * (allow always, deny always), each kind in the runtime's own order. `deny`
 * (the runtime's reject-once option, or a plain cancel) is always the last
 * numbered row and is the decision that carries the optional note for the agent.
 */
export function approvalOptionRows(
  family: ApprovalOptionFamily,
  options: ApprovalPermissionOption[] | undefined,
  t: Translate
): { rows: ApprovalOptionRow[]; deny: ApprovalOptionRow } {
  if (!options?.length) {
    return {
      rows: [{ ...optionCopy('allow_once', undefined, family, t), decision: 'allow' }],
      deny: { ...optionCopy('reject_once', undefined, family, t), decision: 'deny' }
    }
  }
  const rejectOnce = options.find((option) => option.kind === 'reject_once')
  const rows = options
    .filter((option) => option !== rejectOnce)
    .sort((a, b) => OPTION_RANK[a.kind] - OPTION_RANK[b.kind])
    .map((option): ApprovalOptionRow => ({
      ...optionCopy(option.kind, option.name, family, t),
      decision: option.kind.startsWith('allow') ? 'allow' : 'deny',
      choice: { optionId: option.optionId }
    }))
  if (family === 'edit') emphasizeBranches(rows)
  return {
    rows,
    deny: {
      ...optionCopy('reject_once', rejectOnce?.name, family, t),
      decision: 'deny',
      choice: rejectOnce ? { optionId: rejectOnce.optionId } : { cancelled: true }
    }
  }
}
