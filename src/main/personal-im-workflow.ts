import { createHash } from 'node:crypto'
import type { WorkflowNodeRunResultV1, WorkflowNodeV1, WorkflowV1 } from '../shared/app-settings'
import { evaluateCondition, type WorkflowPayload } from './workflow-expression'
import { createWorkflowExecutionPlan } from './workflow-graph-planner'
import type { WorkflowRuntime } from './workflow-runtime'

const MAX_STEPS = 24
const MAX_INPUT_BYTES = 4_096
const MAX_OUTPUT_BYTES = 8_192
const MAX_LITERAL_BYTES = 8_192
export const IM_WORKFLOW_TIMEOUT_MS = 5_000

export type ImWorkflowBinding = { id: string; digest: string; runId?: ReturnType<typeof import('node:crypto').randomUUID> }
type ImWorkflowDescription = ImWorkflowBinding & { name: string }
type SafeNode = Extract<WorkflowNodeV1, { type: 'manual-trigger' | 'template' | 'condition' | 'output' }>
type InputField = { key: string; required: boolean; defaultValue: string }
const SLOT = /\{\{\s*(text|json\.[A-Za-z][A-Za-z0-9_]{0,31})\s*\}\}/g
const ACCESSOR = /^(?:text|json\.[A-Za-z][A-Za-z0-9_]{0,31})$/
const KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/
const OPERATORS = new Set(['contains', 'notContains', 'equals', 'notEquals', 'startsWith', 'endsWith', 'isEmpty', 'isNotEmpty', 'gt', 'gte', 'lt', 'lte'])

function bounded(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && Buffer.byteLength(value) <= limit
}

function safeKey(key: string): boolean {
  return KEY.test(key) && !(key in Object.prototype) && key !== 'prototype'
}

function safeAccessor(value: string): boolean {
  return ACCESSOR.test(value) && (value === 'text' || safeKey(value.slice(5)))
}

function safeLiteral(value: unknown): value is string {
  return bounded(value, MAX_LITERAL_BYTES) && !/\$(?:env|secret)\b|\bprocess\s*\.\s*env\b/i.test(value)
}

function safeTemplate(value: unknown): value is string {
  if (!safeLiteral(value)) return false
  for (const [, expr] of value.matchAll(SLOT)) if (!safeAccessor(expr)) return false
  return !/\{\{|\}\}/.test(value.replace(SLOT, ''))
}

/** Project only reviewed, execution-relevant fields into a detached definition. */
function projectNode(node: WorkflowNodeV1): SafeNode | null {
  if (!bounded(node.id, 128) || !node.id || node.disabled || node.inputs?.length || node.retries ||
      (node.onError !== undefined && node.onError !== 'fail') || node.fallbackJson) return null
  const base = { id: node.id, name: '', disabled: false, position: { x: 0, y: 0 } }
  switch (node.type) {
    case 'manual-trigger': {
      if (node.config.workspaceRoot) return null
      const schema = node.config.inputSchema ?? []
      if (schema.length > 8) return null
      const keys = new Set<string>()
      const inputSchema = []
      for (const field of schema) {
        if (!safeKey(field.key) || keys.has(field.key) || !bounded(field.defaultValue, MAX_INPUT_BYTES) ||
            !safeLiteral(field.defaultValue) || (field.type !== 'text' && field.type !== 'paragraph')) return null
        keys.add(field.key)
        inputSchema.push({ key: field.key, required: field.required, defaultValue: field.defaultValue,
          type: field.type, label: '', options: [], description: '' })
      }
      return { ...base, type: node.type, config: { inputSchema } }
    }
    case 'template':
      return node.config.outputMode === 'text' && safeTemplate(node.config.template)
        ? { ...base, type: node.type, config: { outputMode: 'text', template: node.config.template } } : null
    case 'condition': {
      const { leftExpr, operator, rightValue, caseSensitive } = node.config
      if (!bounded(leftExpr, 64) || (leftExpr.trim() && !safeAccessor(leftExpr.trim())) ||
          !OPERATORS.has(operator) || !safeLiteral(rightValue)) return null
      return { ...base, type: node.type, config: { leftExpr: leftExpr.trim(), operator, rightValue, caseSensitive } }
    }
    case 'output': {
      const { mode, textTemplate, jsonPath } = node.config
      if ((mode !== 'auto' && mode !== 'text') || jsonPath || !safeTemplate(textTemplate)) return null
      return { ...base, type: node.type, config: { mode, textTemplate, jsonPath: '' } }
    }
    default:
      return null
  }
}

function prepare(workflow: WorkflowV1) {
  if (!workflow.enabled || !workflow.callableByAgent || workflow.env.length ||
      !bounded(workflow.id, 128) || !workflow.id || workflow.nodes.length > MAX_STEPS ||
      workflow.connections.length > MAX_STEPS * 2) return null
  const nodes: SafeNode[] = []
  const nodeIds = new Set<string>()
  for (const node of workflow.nodes) {
    const safe = projectNode(node)
    if (!safe || nodeIds.has(safe.id)) return null
    nodes.push(safe)
    nodeIds.add(safe.id)
  }
  const triggers = nodes.filter((node) => node.type === 'manual-trigger')
  if (triggers.length !== 1) return null
  const trigger = triggers[0]
  const edgeIds = new Set<string>()
  const connections = []
  for (const { id, source, target, sourceHandle, targetHandle } of workflow.connections) {
    if (!bounded(id, 128) || !id || edgeIds.has(id) || !nodeIds.has(source) || !nodeIds.has(target) ||
        (sourceHandle !== 'out' && sourceHandle !== 'true' && sourceHandle !== 'false' && sourceHandle !== '') ||
        (targetHandle !== 'in' && targetHandle !== '')) return null
    edgeIds.add(id)
    connections.push({ id, source, target, sourceHandle: sourceHandle || 'out', targetHandle: 'in' })
  }
  const planned = createWorkflowExecutionPlan({ ...workflow, nodes, connections, env: [], runs: [] }, trigger.id)
  if (!planned.ok || planned.plan.incomingByNodeId.has(trigger.id)) return null
  const { outgoingByNodeId } = planned.plan
  for (const node of nodes) {
    const outgoing = outgoingByNodeId.get(node.id) ?? []
    const handles = new Set(outgoing.map((edge) => edge.sourceHandle))
    if (handles.size !== outgoing.length) return null
    if (node.type === 'condition') {
      if (handles.size !== 2 || !handles.has('true') || !handles.has('false')) return null
    } else if (node.type === 'output') {
      if (handles.size) return null
    } else if (handles.size !== 1 || !handles.has('out')) {
      if (node.type !== 'template' || handles.size) return null
    }
  }
  const visited = new Set<string>()
  const visiting = new Set<string>()
  function visit(id: string): boolean {
    if (visiting.has(id)) return false
    if (visited.has(id)) return true
    visiting.add(id)
    for (const edge of outgoingByNodeId.get(id) ?? []) if (!visit(edge.target)) return false
    visiting.delete(id)
    visited.add(id)
    return true
  }
  if (!visit(trigger.id) || visited.size !== nodes.length) return null
  const digest = createHash('sha256').update(JSON.stringify({ version: 1, id: workflow.id, nodes, connections })).digest('hex')
  return { digest, trigger, nodes, connections }
}

export function describeImWorkflow(workflow: WorkflowV1): ImWorkflowDescription | null {
  const prepared = prepare(workflow)
  return prepared && { id: workflow.id, name: workflow.name, digest: prepared.digest }
}

function initialPayload(fields: readonly InputField[], input: string): WorkflowPayload {
  if (!bounded(input, MAX_INPUT_BYTES)) throw new Error('Invalid IM workflow input or input size limit exceeded.')
  if (!fields.length) return { text: input, json: { text: input } }
  const json: Record<string, string> = Object.create(null)
  let source: Record<string, unknown> = Object.create(null)
  if (fields.length === 1) {
    if (input !== '') source[fields[0].key] = input
  } else if (input.trim()) {
    let parsed: unknown
    try { parsed = JSON.parse(input) } catch { throw new Error('IM workflow expects a JSON object of text fields.') }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('IM workflow expects a JSON object of text fields.')
    source = parsed as Record<string, unknown>
    if (Object.keys(source).some((key) => !fields.some((field) => field.key === key))) {
      throw new Error('Unknown IM workflow input field.')
    }
  }
  for (const field of fields) {
    const value = Object.prototype.hasOwnProperty.call(source, field.key) ? source[field.key] : field.defaultValue
    if (typeof value !== 'string') throw new Error(`IM workflow input must be text: ${field.key}`)
    if (field.required && !value.trim()) throw new Error(`Missing required IM workflow input: ${field.key}`)
    json[field.key] = value
  }
  const text = JSON.stringify(json)
  if (!bounded(text, MAX_OUTPUT_BYTES)) throw new Error('IM workflow input payload size limit exceeded.')
  return { text, json }
}

function render(template: string, payload: WorkflowPayload): WorkflowPayload {
  let text = ''
  let bytes = 0
  let from = 0
  function append(value: string): void {
    bytes += Buffer.byteLength(value)
    if (bytes > MAX_OUTPUT_BYTES) throw new Error('IM workflow output size limit exceeded.')
    text += value
  }
  for (const match of template.matchAll(SLOT)) {
    const [slot, expr] = match
    append(template.slice(from, match.index))
    const json = payload.json as Record<string, string>
    append(expr === 'text' ? payload.text : Object.prototype.hasOwnProperty.call(json, expr.slice(5)) ? json[expr.slice(5)] : '')
    from = match.index! + slot.length
  }
  append(template.slice(from))
  if (!bounded(text, MAX_OUTPUT_BYTES)) throw new Error('IM workflow output size limit exceeded.')
  return { text, json: { text } }
}

/** Compile the exact safe definition and capture input before crossing any async boundary. */
export function prepareImWorkflowRun(workflow: WorkflowV1, binding: ImWorkflowBinding, input: string) {
  const prepared = prepare(workflow)
  if (!prepared || workflow.id !== binding.id || prepared.digest !== binding.digest) {
    throw new Error('IM workflow disabled, unsafe, or definition changed; review the binding again.')
  }
  const initial = initialPayload(prepared.trigger.config.inputSchema ?? [], input)
  const byId = new Map(prepared.nodes.map((node) => [node.id, node]))
  const targets = new Map(prepared.connections.map((edge) => [`${edge.source}:${edge.sourceHandle}`, edge.target]))
  return {
    triggerId: prepared.trigger.id,
    execute(deadline: number, signal?: AbortSignal, onResult?: (result: WorkflowNodeRunResultV1) => void): string {
      let node = byId.get(prepared.trigger.id)
      let payload = initial
      let steps = 0
      while (node) {
        if (signal?.aborted) throw new Error('Canceled.')
        if (performance.now() >= deadline) throw new Error('IM workflow timed out.')
        if (++steps > MAX_STEPS) throw new Error('IM workflow step limit exceeded.')
        const startedAt = new Date().toISOString()
        const inputJson = JSON.stringify(payload.json)
        let branch = 'out'
        let error = ''
        try {
          if (node.type === 'template') payload = render(node.config.template, payload)
          if (node.type === 'output' && node.config.mode === 'text') payload = render(node.config.textTemplate, payload)
          if (node.type === 'condition') branch = evaluateCondition(node.config, payload) ? 'true' : 'false'
          if (performance.now() >= deadline) throw new Error('IM workflow timed out.')
        } catch (cause) {
          error = cause instanceof Error ? cause.message : 'IM workflow step failed.'
        }
        onResult?.({ nodeId: node.id, status: error ? 'error' : 'success', startedAt,
          finishedAt: new Date().toISOString(), message: error || (node.type === 'condition' ? branch : node.type),
          inputJson, outputJson: error ? '' : JSON.stringify(payload.json), threadId: '', error })
        if (error) throw new Error(error)
        const next: string | undefined = targets.get(`${node.id}:${branch}`)
        node = next === undefined ? undefined : byId.get(next)
      }
      return payload.text
    }
  }
}

/** Pure simulation: no settings reads, authorization, persistence, or external execution. */
export function simulateImWorkflow(workflow: WorkflowV1, input: string): { output: string } {
  const binding = describeImWorkflow(workflow)
  if (!binding) throw new Error('IM workflow disabled or unsafe.')
  return { output: prepareImWorkflowRun(workflow, binding, input).execute(performance.now() + IM_WORKFLOW_TIMEOUT_MS) }
}

export async function runImWorkflow(
  runtime: WorkflowRuntime,
  binding: ImWorkflowBinding,
  input: string,
  isAuthorized: () => Promise<boolean>
): Promise<{ runId: string; output: string }> {
  return runtime.runImWorkflow(binding, input, isAuthorized)
}
