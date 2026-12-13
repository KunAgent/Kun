import { afterEach } from 'vitest'

// Shared Vitest workers keep this module alive across files. A test that
// closes admission must not leak that into the next file.
// Import lazily inside afterEach so test files can hoist vi.mock() calls for
// transitive dependencies (e.g. windows-startup-native.js) before evaluation.
afterEach(async () => {
  const { ownedProcessAdmissionClosed, resumeOwnedProcessAdmission } = await import('./owned-process.js')
  if (!ownedProcessAdmissionClosed()) return
  try {
    resumeOwnedProcessAdmission()
  } catch {
    // A live owned stack still owns the closed admission.
  }
})
