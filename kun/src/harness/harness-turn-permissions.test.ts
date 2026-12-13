import { describe, expect, it } from 'vitest'
import { HarnessCatalog } from './harness-catalog.js'
import {
  harnessTurnKunPermissionMode,
  harnessTurnNativeAgent,
  harnessTurnPermissionMode
} from './harness-turn-permissions.js'
import { kunToolPermissionModeSettings } from '../contracts/policy.js'

const catalog = new HarnessCatalog()
const full = { approvalPolicy: 'auto' as const, sandboxMode: 'danger-full-access' as const,
  approvalReviewer: 'user' as const, unattended: false, allowUnattendedFullAccess: false }
describe('native permission mapping', () => {
  it('uses the composer full-access grant for Devin and OpenCode', () => {
    expect(harnessTurnPermissionMode(catalog.get('devin')!, full)).toBe('bypass')
    for (const id of ['opencode', 'opencode2']) expect(harnessTurnPermissionMode(catalog.get(id)!, full)).toBe('build')
  })
  it('never raises native defaults above the current host permission or unattended ceiling', () => {
    const def = catalog.get('devin')!
    expect(harnessTurnPermissionMode(def, { ...full, requested: 'bypass', sandboxMode: 'read-only' })).toBe('ask')
    expect(harnessTurnPermissionMode(def, { ...full, requested: 'bypass', approvalPolicy: 'on-request', sandboxMode: 'workspace-write' })).toBe('ask')
    expect(harnessTurnPermissionMode(def, { ...full, unattended: true })).toBe('ask')
    expect(harnessTurnPermissionMode(def, { ...full, unattended: true, allowUnattendedFullAccess: true })).toBe('bypass')
  })
  it('respects explicit narrower native preferences and safely handles legacy values', () => {
    expect(harnessTurnPermissionMode(catalog.get('devin')!, { ...full, requested: 'accept-edits' })).toBe('accept-edits')
    expect(harnessTurnPermissionMode(catalog.get('devin')!, { ...full, requested: 'normal' })).toBe('normal')
    expect(harnessTurnPermissionMode(catalog.get('opencode')!, { ...full, requested: 'plan' })).toBe('plan')
  })
  it('negotiates legacy approval mode only within a writable host scope', () => {
    const def = catalog.get('devin')!
    expect(harnessTurnPermissionMode(def, { ...full, approvalPolicy: 'on-request', sandboxMode: 'workspace-write' })).toBe('normal')
    expect(harnessTurnPermissionMode(def, { ...full, requested: 'normal', sandboxMode: 'read-only' })).toBe('ask')
    expect(harnessTurnPermissionMode(def, { ...full, requested: 'auto', unattended: true })).toBe('ask')
    expect(harnessTurnPermissionMode(def, { ...full, requested: 'ask' })).toBe('ask')
  })
  it('maps the reviewer-approved host scope to Devin Smart and never above it', () => {
    const def = catalog.get('devin')!
    const approveForMe = { ...full, ...kunToolPermissionModeSettings('approve-for-me') }
    expect(harnessTurnPermissionMode(def, approveForMe)).toBe('smart')
    expect(harnessTurnPermissionMode(def, { ...approveForMe, requested: 'bypass' })).not.toBe('bypass')
    expect(harnessTurnPermissionMode(def, { ...full, ...kunToolPermissionModeSettings('ask-for-approval') })).toBe('normal')
  })
  it('applies the base provider permissionMode hook for derived Agents', () => {
    const derived = { ...catalog.get('devin')!, id: 'devin-custom', derivedFrom: 'devin' }
    const approveForMe = { ...full, ...kunToolPermissionModeSettings('approve-for-me') }
    const ask = { ...full, ...kunToolPermissionModeSettings('ask-for-approval') }
    expect(harnessTurnPermissionMode(derived, approveForMe)).toBe('smart')
    expect(harnessTurnPermissionMode(derived, ask)).toBe('normal')
    expect(harnessTurnPermissionMode(derived, full)).toBe('bypass')
  })
  it('never falls back to a wider first entry from a custom Agent', () => {
    const definition = catalog.get('devin')!
    const wideFirst = { ...definition, permissionModes: [...definition.permissionModes].reverse() }
    expect(harnessTurnPermissionMode(wideFirst, { ...full, requested: 'bypass', sandboxMode: 'read-only' })).toBe('ask')
    const onlyFull = { ...definition, permissionModes: definition.permissionModes.filter((mode) => mode.kunPermissionMode === 'full-access') }
    expect(() => harnessTurnPermissionMode(onlyFull, { ...full, sandboxMode: 'read-only' })).toThrow('no permission mode')
  })
  it('keeps read-only and unattended work in the strictest native mode despite equal approval bounds', () => {
    const definition = { ...catalog.get('devin')!, id: 'test-modes', permissionModes: [
      { id: 'plan', label: 'Plan (read-only)', kunPermissionMode: 'ask-for-approval' as const },
      { id: 'default', label: 'Default (writes after approval)', kunPermissionMode: 'ask-for-approval' as const },
      { id: 'bypass', label: 'Bypass', kunPermissionMode: 'full-access' as const }
    ] }
    expect(harnessTurnPermissionMode(definition, { ...full, sandboxMode: 'read-only' })).toBe('plan')
    expect(harnessTurnPermissionMode(definition, { ...full, sandboxMode: 'read-only', requested: 'default' })).toBe('plan')
    expect(harnessTurnPermissionMode(definition, { ...full, unattended: true, requested: 'default' })).toBe('plan')
    expect(harnessTurnPermissionMode(definition, { ...full, approvalPolicy: 'on-request', sandboxMode: 'workspace-write' })).toBe('default')
  })
  it('maps Pi native permission ids back to Kun modes without widening beyond the host ceiling', () => {
    const pi = catalog.get('pi')!
    const approveForMe = { ...full, ...kunToolPermissionModeSettings('approve-for-me') }
    const ask = { ...full, ...kunToolPermissionModeSettings('ask-for-approval') }

    expect(harnessTurnPermissionMode(pi, full)).toBe('bypass')
    expect(harnessTurnPermissionMode(pi, approveForMe)).toBe('auto')
    expect(harnessTurnPermissionMode(pi, ask)).toBe('ask')

    expect(harnessTurnKunPermissionMode(pi, { permissionModeId: 'bypass', ...full })).toBe('full-access')
    expect(harnessTurnKunPermissionMode(pi, { permissionModeId: 'auto', ...approveForMe })).toBe('approve-for-me')
    expect(harnessTurnKunPermissionMode(pi, { permissionModeId: 'ask', ...ask })).toBe('ask-for-approval')

    // Narrower harness override stays narrower under a wider host policy.
    expect(harnessTurnKunPermissionMode(pi, { permissionModeId: 'auto', ...full })).toBe('approve-for-me')
    expect(harnessTurnKunPermissionMode(pi, { permissionModeId: 'ask', ...full })).toBe('ask-for-approval')

    // Native ids never widen above the captured host policy or read-only sandbox.
    expect(harnessTurnKunPermissionMode(pi, { permissionModeId: 'bypass', ...approveForMe })).toBe('approve-for-me')
    expect(harnessTurnKunPermissionMode(pi, { permissionModeId: 'bypass', ...ask })).toBe('ask-for-approval')
    expect(harnessTurnKunPermissionMode(pi, { permissionModeId: 'bypass', ...full, sandboxMode: 'read-only' })).toBe('ask-for-approval')

    // Missing or unrecognized native ids fail closed.
    expect(harnessTurnKunPermissionMode(pi, { permissionModeId: undefined, ...full })).toBe('ask-for-approval')
    expect(harnessTurnKunPermissionMode(pi, { permissionModeId: 'unknown', ...full })).toBe('ask-for-approval')
  })
})

describe('native Agent selection', () => {
  const base = { sandboxMode: 'workspace-write' as const, unattended: false, allowUnattendedFullAccess: false }
  it('forwards a picked Agent only for harnesses that publish native Agents', () => {
    for (const id of ['opencode', 'opencode2']) expect(harnessTurnNativeAgent(catalog.get(id)!, { ...base, requested: ' docs ' })).toBe('docs')
    expect(harnessTurnNativeAgent(catalog.get('devin')!, { ...base, requested: 'docs' })).toBeUndefined()
    expect(harnessTurnNativeAgent(catalog.get('opencode')!, { ...base, requested: '  ' })).toBeUndefined()
  })
  it('keeps the strictest mode for read-only and unattended turns', () => {
    const def = catalog.get('opencode')!
    expect(harnessTurnNativeAgent(def, { ...base, requested: 'build', sandboxMode: 'read-only' })).toBeUndefined()
    expect(harnessTurnNativeAgent(def, { ...base, requested: 'build', unattended: true })).toBeUndefined()
    expect(harnessTurnNativeAgent(def, { ...base, requested: 'build', unattended: true, allowUnattendedFullAccess: true })).toBe('build')
  })
})
