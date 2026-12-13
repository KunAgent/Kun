import type { z } from 'zod'
import type { MobileStep } from '../../../kun/src/contracts/mobile-device.js'
import type { MobileNode } from '../../shared/local-simulator'

export type Step = z.infer<typeof MobileStep>
type Handler = (thread: string, step: Step, signal: AbortSignal) => Promise<{ ok: boolean; output: unknown }>
let active: Handler | undefined
export function bindMobile(handler: Handler) {
  active = handler
  return () => { if (active === handler) active = undefined }
}
export async function invokeMobile(thread: string, step: Step, signal: AbortSignal) {
  try {
    if (active && !signal.aborted) return await active(thread, step, signal)
  } catch { /* never expose raw device diagnostics */ }
  return { ok: false, output: 'Not verified. Check mobile panel consent, target and device state. Do not repeat taps.' }
}

export function selectNode(nodes: MobileNode[], step: Step) {
  const matches = nodes.filter(n => (step.row === undefined || n.row === step.row) &&
    (n.identifier === step.target || n.label === step.target))
  const n = matches[0]
  if (matches.length !== 1 || !n.enabled || !(n.width > 0 && n.height > 0 && n.x >= 0 && n.y >= 0 &&
    n.x + n.width <= 1.000001 && n.y + n.height <= 1.000001)) throw new Error('SIMULATOR_TARGET_AMBIGUOUS')
  return n
}

export async function executeStep(step: Step, read: () => Promise<MobileNode[]>, tap: (node: MobileNode) => Promise<void>, current: () => boolean) {
  const check = () => { if (!current()) throw new Error('SIMULATOR_SESSION_ENDED') }
  const matches = (nodes: MobileNode[]) => nodes.some(n => n.label === step.expect || n.identifier === step.expect)
  check()
  let nodes = await read()
  check()
  if (step.action === 'snapshot') return { ok: true, output: nodes }
  if (step.action === 'tap') {
    const node = selectNode(nodes, step)
    if (matches(nodes) !== !!step.gone) throw new Error('SIMULATOR_EXPECTATION_ALREADY_MET')
    await tap(node)
  } else if (nodes.length && matches(nodes) !== !!step.gone) return { ok: true, output: 'matched' }
  const deadline = Date.now() + 8000
  do {
    await new Promise(resolve => setTimeout(resolve, 400))
    check()
    nodes = await read()
    check()
    if (nodes.length && matches(nodes) !== !!step.gone) return { ok: true, output: 'matched' }
  } while (Date.now() < deadline)
  return { ok: false, output: 'Unverified: expected change not observed. Do not repeat taps.' }
}
