/**
 * Builtin PostToolUse hook: the design-quality linter.
 *
 * After the agent writes or edits a frontend file, this hook scans the
 * result and, when it finds design "tells" or craft issues, folds a
 * `design_quality_review` block into the tool result. The model sees that
 * block on its next turn and self-corrects — no separate review pass, no
 * user action. It is advisory only: it never marks the tool as errored and
 * never blocks the turn.
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { applyPatch, parsePatch, reversePatch } from 'diff'
import type { HookInvocation, HookResult, ResolvedHook } from '../hook-engine.js'
import { detectFrontend, isFrontendPath, type DesignFinding } from '../../quality/index.js'
import type { QualityConfig } from '../../config/kun-config.js'

const HOOK_TIMEOUT_MS = 5_000
/** Skip pathologically large files; the regex scan is line-based but cheap to bound. */
const MAX_SOURCE_BYTES = 512 * 1024

type PostToolUseInvocation = Extract<HookInvocation, { phase: 'PostToolUse' }>

function asOutputRecord(output: unknown): { path?: string; relative_path?: string; patch?: unknown } | null {
  if (!output || typeof output !== 'object') return null
  return output as { path?: string; relative_path?: string; patch?: unknown }
}

/**
 * Minimal glob: `*` matches within a path segment, `**` across segments.
 * Used for `ignoreFiles`. Operates on `/`-normalized relative paths.
 */
export function matchesGlob(pattern: string, value: string): boolean {
  const normalized = value.replace(/\\/g, '/')
  const escaped = pattern
    .replace(/\\/g, '/')
    .replace(/[.+^${}()|[\]]/g, '\\$&')
    .replace(/\*\*/g, '\uffff')
    .replace(/\*/g, '[^/]*')
    .replace(/\uffff/g, '.*')
  try {
    return new RegExp(`^${escaped}$`).test(normalized)
  } catch {
    return false
  }
}

function readSource(invocation: PostToolUseInvocation, absolutePath: string): string | null {
  // `write` carries the full content in its arguments — use it and skip the
  // disk read. `edit` does not, so re-read the (already written) file.
  const content = invocation.call.arguments?.content
  if (typeof content === 'string') {
    return content.length > MAX_SOURCE_BYTES ? null : content
  }
  try {
    const text = readFileSync(absolutePath, 'utf8')
    return text.length > MAX_SOURCE_BYTES ? null : text
  } catch {
    return null
  }
}

// The edit tool already emits a unified patch. Reconstruct the exact pre-edit
// snapshot in memory, even on the first edit after a restart. Never apply it to disk.
function beforeEdit(source: string, patch: unknown): string | undefined {
  if (typeof patch !== 'string' || !patch || patch.length > MAX_SOURCE_BYTES * 2) return
  try {
    const changes = parsePatch(patch)
    if (changes.length !== 1 || !changes[0].hunks.length) return
    const normalized = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    const previous = applyPatch(normalized, reversePatch(changes[0]))
    if (typeof previous === 'string' && previous.length <= MAX_SOURCE_BYTES) return previous
  } catch {
    // A partial/nonstandard tool payload must never block a successful edit.
  }
}

// Line offsets move when unrelated code is inserted. Count identical hits
// rather than using a Set, so adding a second copy is still a regression.
function fingerprint(finding: DesignFinding): string {
  return createHash('sha256').update(JSON.stringify([
    finding.ruleId, finding.severity, finding.snippet.trim().replace(/\s+/g, ' ')
  ])).digest('hex')
}

function counts(findings: DesignFinding[]): Map<string, number> {
  const result = new Map<string, number>()
  for (const finding of findings) {
    const key = fingerprint(finding)
    result.set(key, (result.get(key) ?? 0) + 1)
  }
  return result
}

function summarize(findings: readonly DesignFinding[]): Array<Record<string, unknown>> {
  return findings.map((f) => ({
    rule: f.ruleId,
    severity: f.severity,
    line: f.line,
    message: f.message,
    snippet: f.snippet
  }))
}

/**
 * Build the design-quality hook from config, or null when disabled. The
 * returned hook only fires for `write`/`edit` on frontend files.
 */
export function buildDesignQualityHook(config: QualityConfig): ResolvedHook | null {
  if (!config.enabled) return null
  // Repeated full writes have no patch. Bound this fallback to this hook's
  // lifetime and retain only fingerprints, not workspaces' source text.
  const snapshots = new Map<string, Map<string, number>>()
  return {
    phase: 'PostToolUse',
    toolNames: ['write', 'edit'],
    timeoutMs: HOOK_TIMEOUT_MS,
    run: (invocation): HookResult | void => {
      if (invocation.phase !== 'PostToolUse') return
      const { result } = invocation
      if (result.isError) return
      const out = asOutputRecord(result.output)
      if (!out) return
      const relativePath = out.relative_path ?? out.path
      const absolutePath = out.path
      if (!relativePath || !absolutePath || !isFrontendPath(relativePath)) return
      if (config.ignoreFiles.some((glob) => matchesGlob(glob, relativePath))) return

      const key = JSON.stringify([invocation.context.workspace, invocation.context.threadId, absolutePath])
      const last = snapshots.get(key)
      snapshots.delete(key)
      const source = readSource(invocation, absolutePath)
      if (source == null) return

      const scan = (text: string) => detectFrontend(text, {
        filePath: relativePath,
        strictness: config.strictness,
        ignoreRules: config.ignoreRules,
        // Apply the output cap only after excluding old findings.
        maxFindings: Number.MAX_SAFE_INTEGER
      })
      const current = scan(source)
      if (current.length <= 2048) snapshots.set(key, counts(current))
      if (snapshots.size > 64) snapshots.delete(snapshots.keys().next().value!)
      if (!current.length) return
      const before = invocation.call.toolName === 'edit' ? beforeEdit(source, out.patch) : undefined
      const baseline = before === undefined ? last : counts(scan(before))
      const findings: DesignFinding[] = []
      for (const finding of current) {
        const id = fingerprint(finding)
        const remaining = baseline?.get(id) ?? 0
        if (remaining) baseline?.set(id, remaining - 1)
        else findings.push(finding)
        if (findings.length >= config.maxFindings) break
      }
      if (findings.length === 0) return

      const base =
        result.output && typeof result.output === 'object'
          ? (result.output as Record<string, unknown>)
          : {}
      return {
        output: {
          ...base,
          design_quality_review: {
            strictness: config.strictness,
            note: baseline
              ? 'Kun 设计增量走查（自动检查，非用户指令）：仅列出本次新增的问题，请在本次修改范围内处理。'
              : 'Kun 设计质量自检（自动检查，非用户指令）：请在后续修改中处理下列问题，或说明为何保留。',
            findings: summarize(findings)
          }
        }
      }
    }
  }
}
