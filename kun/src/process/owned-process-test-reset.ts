import { afterEach } from 'vitest'

// Shared Vitest workers keep this module alive across files. A test that
// closes admission must not leak that into the next file.
// Import lazily inside afterEach so test files can hoist vi.mock() calls for
// transitive dependencies (e.g. windows-startup-native.js) before evaluation,
// and tolerate test files that partially mock ./owned-process.js itself.
afterEach(async () => {
  let mod: Partial<typeof import('./owned-process.js')>
  try {
    mod = await import('./owned-process.js')
  } catch {
    return
  }
  let closed = false
  let resume: (() => void) | undefined
  try {
    if (typeof mod.ownedProcessAdmissionClosed === 'function') {
      closed = mod.ownedProcessAdmissionClosed()
      resume = mod.resumeOwnedProcessAdmission
    }
  } catch {
    // Test file mocked ./owned-process.js without admission exports, so it
    // never closed real owned-process admission.
    return
  }
  if (!closed || typeof resume !== 'function') return
  try {
    resume()
  } catch {
    // A live owned stack still owns the closed admission.
  }
})
