import { desktopInputArbiter } from './input-arbiter'
import type { DesktopInputPort } from './session-service'

// Drain held keys and suppress new native/Wayland injections during trusted OS prompts.
const inputs = new Set<DesktopInputPort>()
let prompting = false
export function guardFileConsent(port: DesktopInputPort): DesktopInputPort {
  return {
    async start(...args) { await port.start(...args); inputs.add(port) },
    ready: () => port.ready?.() ?? Promise.resolve(),
    setupLease: ms => port.setupLease?.(ms) ?? Promise.resolve(), lease: ms => port.lease(ms),
    input: event => prompting ? Promise.resolve() : port.input(event),
    release: () => port.release(),
    async stop() { try { await port.stop() } finally { inputs.delete(port) } }
  }
}

export async function withFileConsent<T>(dialog: () => Promise<T>) {
  if (prompting) throw Error('BUSY')
  const dismiss = desktopInputArbiter.beginLocalDialog()
  prompting = true
  try {
    await Promise.all([...inputs].map(port => port.release()))
    await new Promise(resolve => setTimeout(resolve, 200))
    return await dialog()
  } finally { prompting = false; dismiss() }
}
