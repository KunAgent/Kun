/**
 * Shared Work-document profile: callout type table, HTML allowlist, and the
 * inline-math recognition rule. Used by the renderer editor, the shared
 * remark plugins, and the export render pipeline.
 */

/** Callout type → lucide-style icon name + palette slot. Unknown but legal
 * types render with the `note` style while keeping their original case. */
export type WorkCalloutKind = {
  /** Aliases normalized to this canonical type (lowercase). */
  aliases: string[]
  /** Icon identifier for the NodeView header button. */
  icon: 'note' | 'tip' | 'important' | 'warning' | 'caution' | 'info' | 'todo' |
    'abstract' | 'success' | 'question' | 'failure' | 'danger' | 'bug' | 'example' | 'quote'
  /** Accent color token name used by the stylesheet. */
  tone: 'blue' | 'green' | 'purple' | 'yellow' | 'red' | 'cyan' | 'gray'
}

export const WORK_CALLOUT_TYPES: Record<string, WorkCalloutKind> = {
  note: { aliases: ['note'], icon: 'note', tone: 'blue' },
  tip: { aliases: ['tip', 'hint'], icon: 'tip', tone: 'green' },
  important: { aliases: ['important'], icon: 'important', tone: 'purple' },
  warning: { aliases: ['warning'], icon: 'warning', tone: 'yellow' },
  caution: { aliases: ['caution', 'attention'], icon: 'caution', tone: 'red' },
  info: { aliases: ['info'], icon: 'info', tone: 'blue' },
  todo: { aliases: ['todo'], icon: 'todo', tone: 'blue' },
  abstract: { aliases: ['abstract', 'summary', 'tldr'], icon: 'abstract', tone: 'cyan' },
  success: { aliases: ['success', 'check', 'done'], icon: 'success', tone: 'green' },
  question: { aliases: ['question', 'help', 'faq'], icon: 'question', tone: 'yellow' },
  failure: { aliases: ['failure', 'fail', 'missing'], icon: 'failure', tone: 'red' },
  danger: { aliases: ['danger', 'error'], icon: 'danger', tone: 'red' },
  bug: { aliases: ['bug'], icon: 'bug', tone: 'red' },
  example: { aliases: ['example'], icon: 'example', tone: 'purple' },
  quote: { aliases: ['quote', 'cite'], icon: 'quote', tone: 'gray' }
}

const CALLOUT_ALIAS_INDEX = new Map<string, string>()
for (const [canonical, def] of Object.entries(WORK_CALLOUT_TYPES)) {
  for (const alias of def.aliases) CALLOUT_ALIAS_INDEX.set(alias, canonical)
}

/** Normalize a `> [!TYPE]` marker to its canonical callout type. */
export function resolveWorkCalloutType(typeRaw: string): string {
  return CALLOUT_ALIAS_INDEX.get(typeRaw.toLowerCase()) ?? 'note'
}

