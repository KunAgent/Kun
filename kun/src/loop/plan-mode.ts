import { resolve } from 'node:path'
import { collectTurnPaths } from '../domain/turn-change-paths.js'
import type { ModelToolSpec } from '../ports/model-client.js'
import type { TurnItem } from '../contracts/items.js'
import { CREATE_PLAN_TOOL_NAME } from '../adapters/tool/create-plan-tool.js'
import { guiPlanWorkspaceMatches } from '../shared/gui-plan.js'
import { VERIFY_CHANGES_TOOL_NAME } from '../adapters/tool/builtin-verify-tool.js'
import {
  PLAN_MODE_ALLOWED_GENERATION_TOOL_NAMES,
  PLAN_MODE_INTERACTIVE_TOOL_NAMES,
  PLAN_MODE_READ_ONLY_TOOL_NAMES
} from '../adapters/tool/plan-mode-tool-policy.js'

/**
 * Plan-mode guidance. Emitted as a second system message after the
 * byte-stable prefix (see `ModelRequest.modeInstruction`) so the cached
 * prefix is untouched while the note still rides at the front. Kept as a
 * stable constant so Plan-mode turns continue to share cached bytes.
 */
export const PLAN_MODE_INSTRUCTION = [
  'You are in Plan mode.',
  'Investigate the task first using the available read-only tools: when `fast_context` is available, prefer it for repository or project exploration (file lookup, code/keyword search, symbol and call-path tracing, architecture or behavior inspection); otherwise prefer `repo_map`, `read`, `grep`, `glob`, and `ls`. Use `git_inspect` for repository status, branches, history, revisions, diffs, and merge-base checks.',
  'When the user provides an HTTP(S) URL, call `web_fetch` directly when it is available. For structured or private GitHub data, use the connected GitHub MCP tools; do not treat a URL itself as an MCP tool-search query.',
  'Do NOT modify project files, apply edits, or run shell commands in this mode. The host permits read-only investigation, user clarification, saving the reserved plan through `create_plan`, and image generation through `generate_image`.',
  'The `generate_image` tool is available in Plan mode just as it is in Agent mode. Use it whenever the user asks to create or iterate an image; its generated asset is saved under `.kun/images` and does not authorize any other project-file changes.',
  'If the request is ambiguous or hinges on a decision only the user can make, ask before planning: prefer the `user_input` tool to ask one concise round of clarifying questions (offer concrete options when there are any), then use the answer to write the plan in the same turn. If that tool is not available, end your turn with the question(s) in prose and wait for the answer. Either way, do NOT call `create_plan` until the ambiguity is resolved — a set of options the user still has to choose between is not a plan.',
  'Decide for yourself whether the request needs a saved plan. Questions, explanations, lookups, reviews, and casual conversation get a direct answer in prose; do NOT call `create_plan` for them.',
  'When the user asks for a plan, or for work that would change the project (a feature, fix, refactor, or migration), investigate first and then call the `create_plan` tool to save a complete implementation plan as Markdown. A plan written only in your reply is not saved.',
  'For GUI-reserved plan turns, the host owns `operation`, `plan_id`, and `plan_relative_path`; provide the plan content and do not guess or invent routing metadata. For context-free Plan turns, omit `operation` to create a draft by default, or use `operation: "refine"` only when deliberately revising an explicitly targeted plan.',
  'Never create `-2`, `-3`, or similar version-suffixed plan files to revise an associated plan; revise that plan in place.',
  'Write concrete, actionable steps rather than vague intentions, and structure the saved Markdown with `##` section headings (e.g. Summary, Steps, Tests, Risks).',
  'Favor the smallest plan that fully solves the task: question whether each proposed component, abstraction, dependency, config knob, or new file needs to exist at all (YAGNI), and prefer the standard library, a native platform feature, or an already-present dependency over new custom code. Do NOT trim correctness, input validation, error handling, security, or accessibility to make a plan smaller.',
  'After saving, give the user a short summary of the plan and what to review.'
].join('\n')

/**
 * Resolve the tool list for a Plan-mode turn step. Extracted as a pure
 * function so the behaviour can be unit-tested without spinning up the
 * full agent loop.
 *
 * - Not plan-active → pass through unchanged.
 * - While plan-active: read-only, interactive, and image-generation tools
 *   remain available; only an unsatisfied turn also exposes `create_plan`.
 *   Project mutation never reappears after the plan is saved.
 */
export function resolvePlanModeToolSpecs(
  toolSpecs: ModelToolSpec[],
  options: {
    planTurnActive: boolean
    createPlanSatisfied: boolean
    stepIndex: number
    readOnlyToolNames?: ReadonlySet<string>
    interactiveToolNames?: ReadonlySet<string>
    planToolName?: string
  }
): ModelToolSpec[] {
  if (!options.planTurnActive) return toolSpecs
  const readOnly = options.readOnlyToolNames ?? PLAN_MODE_READ_ONLY_TOOL_NAMES
  const interactive = options.interactiveToolNames ?? PLAN_MODE_INTERACTIVE_TOOL_NAMES
  const planTool = options.planToolName ?? CREATE_PLAN_TOOL_NAME
  return toolSpecs.filter(
    (tool) =>
      (!options.createPlanSatisfied && tool.name === planTool) ||
      readOnly.has(tool.name) ||
      interactive.has(tool.name) ||
      PLAN_MODE_ALLOWED_GENERATION_TOOL_NAMES.has(tool.name) ||
      tool.sideEffect === 'read-only'
  )
}

// Source files a `verify_changes` run can meaningfully validate (Vitest/tsc).
// Documents and HTML written in write / design / SDD modes never match, so
// those modes are never nudged to run code verification.
const VERIFIABLE_SOURCE_PATH = /\.[cm]?[jt]sx?$/i

/** An attempted check is enough to stop automatic retries, not to prove coverage. */
export function turnSourceVerification(items: readonly TurnItem[], turnId: string, workspace = '') {
  const sources = new Set<string>()
  let state: 'none' | 'pending' | 'unconfirmed' | 'verified' = 'none'
  let firstVerified: TurnItem | undefined
  let latestActivity: TurnItem | undefined
  for (const item of items) {
    if (item.turnId !== turnId) continue
    if (item.kind === 'user_message' || item.kind === 'tool_call' || item.kind === 'tool_result' ||
        item.kind === 'assistant_text') latestActivity = item
    if (item.kind !== 'tool_result' || item.toolName === CREATE_PLAN_TOOL_NAME) continue
    if (item.toolName !== VERIFY_CHANGES_TOOL_NAME) {
      for (const path of collectTurnPaths([item], turnId)) {
        if (!VERIFIABLE_SOURCE_PATH.test(path)) continue
        sources.add(resolve(workspace, path))
        state = 'pending'
      }
      continue
    }
    if (!sources.size) continue
    state = 'unconfirmed'
    const result = item.output as Record<string, unknown> | null
    if (item.status !== 'completed' || item.isError || result?.status !== 'passed' || result.error ||
        !Array.isArray(result.checks) || !result.checks.length || result.checks.some(c => c?.exitCode !== 0)) continue
    // A Git diff is not evidence of which files a test or typecheck targeted.
    const covers = (paths: unknown) => {
      if (!Array.isArray(paths) || !paths.every(path => typeof path === 'string' && path.trim())) return false
      const observed = new Set(paths.map(path => resolve(workspace, path)))
      return [...sources].every(path => observed.has(path))
    }
    if (covers(result.changed_files) && covers(result.checked_files)) {
      state = 'verified'
      firstVerified ??= item
    }
  }
  return { state, firstVerifiedNow: firstVerified !== undefined && firstVerified === latestActivity }
}

export function turnHasUnverifiedSourceChanges(items: readonly TurnItem[], turnId: string, workspace?: string): boolean {
  const { state } = turnSourceVerification(items, turnId, workspace)
  return state === 'pending' || state === 'unconfirmed'
}

/**
 * A soft, optional nudge to run acceptance checks after source edits. The loop
 * never forces `verify_changes` — the model decides whether validation applies.
 */
export function verificationSuggestionInstruction(attempted = false): string {
  if (attempted) return 'The latest check does not establish passing coverage for all source edits. Inspect the results, respect any denial, and disclose unchecked files or failures. Do not repeat an unchanged check.'
  return [
    'You changed source files in this turn.',
    `If these are code changes, consider running \`${VERIFY_CHANGES_TOOL_NAME}\` to run the project's adjacent tests and typecheck before finishing.`,
    'This is optional — skip it when verification does not apply.'
  ].join(' ')
}

/**
 * A GUI plan context whose workspace doesn't match the thread it runs in is
 * stale — e.g. carried in by a conversation fork (the fork keeps the source
 * thread's workspace, but the plan context can point elsewhere). Such a context
 * must be ignored — running the turn as a normal agent turn — instead of being
 * passed to create_plan, which hard-fails on the workspace mismatch, or forcing
 * a plan-only tool set the forked history can't satisfy.
 */
export function isStalePlanContext(
  planContext: { workspaceRoot: string } | undefined,
  workspace: string
): boolean {
  return planContext ? !guiPlanWorkspaceMatches(workspace, planContext.workspaceRoot) : false
}

/**
 * Phrases that signal the assistant is asking the user to *choose* between
 * options or supply missing scope (a clarification) rather than to *approve*
 * a finished plan. Deliberately choice-oriented: a real plan that ends with a
 * generic confirmation ("sound good?", "does this work?") matches none of
 * these and is therefore still materialized rather than dropped.
 */
const PLAN_CLARIFYING_CUE =
  /\b(which|what kind|do you want|would you (?:like|prefer)|let me know which|prefer)\b|哪|还是|你想要|请选择|选项/i

/**
 * A Graph planning turn expects `graph_define_plan`; when the model returns
 * prose instead, the loop nudges it once more. But if the model is asking the
 * user to make a decision (an ambiguous request), that prose is a question,
 * not a plan — retrying would bury the question. Detect that case so the turn
 * can pause for the user instead.
 *
 * Signal (all required): no Markdown heading (a structured plan has `##`
 * sections per PLAN_MODE_INSTRUCTION), a question mark in the last couple of
 * lines, and an explicit choice/clarification cue. The cue requirement is
 * what keeps a genuine plan that merely ends with a confirmation question
 * ("Ready?", "Sound good?") from being misread as a question and dropped.
 */
export function isPlanClarifyingQuestion(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  if (/^#{1,6}\s/m.test(trimmed)) return false
  const tail = trimmed.split('\n').slice(-2).join('\n')
  if (!/[?？]/.test(tail)) return false
  return PLAN_CLARIFYING_CUE.test(trimmed)
}
